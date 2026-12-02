import { getStore } from "@netlify/blobs";

const CACHE_KEY = "latest-lme";
const CACHE_TTL_MS = 30 * 60 * 1000;

function json(data, status=200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300, stale-while-revalidate=600",
      "access-control-allow-origin": "*"
    }
  });
}

export default async () => {
  const apiKey = process.env.METALS_DEV_API_KEY;
  if (!apiKey) {
    return json({ error: "LME veri bağlantısı kurulmamış. Netlify ortam değişkenlerine METALS_DEV_API_KEY eklenmeli." }, 503);
  }

  const store = getStore("parla-market-data");
  const now = Date.now();

  try {
    const cached = await store.get(CACHE_KEY, { type: "json" });
    if (cached && cached.fetchedAt && now - cached.fetchedAt < CACHE_TTL_MS) {
      return json({ ...cached, cached: true });
    }

    const endpoint = new URL("https://api.metals.dev/v1/latest");
    endpoint.searchParams.set("api_key", apiKey);
    endpoint.searchParams.set("currency", "USD");
    endpoint.searchParams.set("unit", "mt");

    const response = await fetch(endpoint, {
      headers: { "Accept": "application/json" },
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) throw new Error(`Veri sağlayıcı HTTP ${response.status}`);
    const raw = await response.json();
    if (raw.status !== "success" || !raw.metals) {
      throw new Error(raw.error_message || "LME verisi alınamadı.");
    }

    const metals = raw.metals;
    const fx = Number(raw.currencies?.TRY);
    const prices = {
      copper: Number(metals.lme_copper),
      aluminium: Number(metals.lme_aluminum),
      zinc: Number(metals.lme_zinc),
      nickel: Number(metals.lme_nickel)
    };

    for (const [name, value] of Object.entries(prices)) {
      if (!Number.isFinite(value) || value <= 0) {
        throw new Error(`LME ${name} fiyatı veri paketinde bulunamadı. API planını ve sembolleri kontrol edin.`);
      }
    }
    if (!Number.isFinite(fx) || fx <= 0) {
      throw new Error("USD/TRY kuru veri paketinde bulunamadı.");
    }

    const result = {
      source: "Metals.Dev / LME",
      unit: "USD per metric tonne",
      currency: "USD",
      prices,
      usdTry: fx,
      providerTimestamp: raw.timestamp || null,
      fetchedAt: now
    };
    await store.setJSON(CACHE_KEY, result);
    return json({ ...result, cached: false });
  } catch (error) {
    const cached = await store.get(CACHE_KEY, { type: "json" }).catch(() => null);
    if (cached) return json({ ...cached, cached: true, stale: true, warning: "Güncel veri alınamadı; son başarılı veri gösteriliyor." });
    return json({ error: error?.message || "LME verisi şu anda alınamıyor." }, 502);
  }
};
