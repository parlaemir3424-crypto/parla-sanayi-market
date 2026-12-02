import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";
import seed from "./seed-products.json" with { type: "json" };

const STORE = "parla-catalog";
const COOKIE = "parla_admin";
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const DEFAULT_SETTINGS = {
  address: "İMES San. Sit. C Blok, 303. Sk. No: 5/A, Ümraniye / İSTANBUL",
  phone: "0543 380 40 45",
  email: "parlasanayi@market.com",
  mapQuery: "İMES Sanayi Sitesi C Blok 303 Sokak No 5/A Ümraniye İstanbul"
};

function json(data, status=200, headers={}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type":"application/json; charset=utf-8", "cache-control":"no-store", ...headers } });
}
function secret() { return process.env.SESSION_SECRET || ""; }
function password() { return process.env.ADMIN_PASSWORD || ""; }
function sign(payload) {
  return crypto.createHmac("sha256", secret()).update(payload).digest("hex");
}
function cookieValue(payload) { return `${payload}.${sign(payload)}`; }
function validCookie(req) {
  if (!secret() || !password()) return false;
  const raw = req.headers.get("cookie") || "";
  const item = raw.split(";").map(x=>x.trim()).find(x=>x.startsWith(COOKIE+"="));
  if (!item) return false;
  const value = decodeURIComponent(item.slice(COOKIE.length+1));
  const dot = value.lastIndexOf(".");
  if (dot < 1) return false;
  const payload = value.slice(0,dot), sig=value.slice(dot+1);
  const expected=sign(payload);
  if (sig.length!==expected.length || !crypto.timingSafeEqual(Buffer.from(sig),Buffer.from(expected))) return false;
  try { return JSON.parse(Buffer.from(payload,"base64url").toString()).exp > Date.now(); } catch { return false; }
}
function authCookie() {
  const payload=Buffer.from(JSON.stringify({exp:Date.now()+8*60*60*1000})).toString("base64url");
  return `${COOKIE}=${encodeURIComponent(cookieValue(payload))}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=28800`;
}
function clearCookie() { return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`; }
function isSameSite(req) {
  const origin=req.headers.get("origin");
  if (!origin) return true;
  try { return new URL(origin).host === new URL(req.url).host; } catch { return false; }
}
function cleanText(v,max=10000) { return String(v ?? "").trim().slice(0,max); }
function safeProduct(p) {
  return {
    id: cleanText(p.id,60), name:cleanText(p.name,160), category:cleanText(p.category,100),
    badge:cleanText(p.badge,100), description:cleanText(p.description,700),
    alt:cleanText(p.alt,180), image:cleanText(p.image,500),
    details:cleanText(p.details,12000), active:p.active !== false
  };
}
async function load(store) {
  let data=await store.get("products",{type:"json"});
  if (!Array.isArray(data)) {
    data=seed;
    await store.setJSON("products",data);
  }
  return data;
}
export default async (req) => {
  const store=getStore(STORE);
  const url=new URL(req.url);
  const action=url.searchParams.get("action") || "";
  if (req.method==="GET" && action==="image") {
    const products=await load(store);
    const id=url.searchParams.get("id");
    const p=products.find(x=>x.id===id);
    if (!p || !p.image?.startsWith("data:image/")) return new Response("Not found",{status:404});
    const match=p.image.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) return new Response("Invalid image",{status:415});
    return new Response(Buffer.from(match[2],"base64"),{headers:{"content-type":match[1],"cache-control":"public, max-age=3600","x-content-type-options":"nosniff"}});
  }
  if (req.method==="GET" && action==="products") {
    const products=await load(store);
    return json(products.filter(p=>p.active!==false).map(p=>({...p,details:p.details||""})));
  }
  if (req.method==="GET" && action==="settings") {
    const saved=await store.get("settings",{type:"json"});
    return json({...DEFAULT_SETTINGS,...(saved && typeof saved==="object" ? saved : {})});
  }
  if (!isSameSite(req)) return json({error:"Geçersiz istek kaynağı."},403);
  if (req.method==="POST") {
    let body={}; try { body=await req.json(); } catch { return json({error:"Geçersiz JSON."},400); }
    if (body.action==="login") {
      if (!password() || !secret()) return json({error:"Netlify ortam değişkenleri eksik. ADMIN_PASSWORD ve SESSION_SECRET tanımlanmalı."},503);
      const username=String(body.username||"");
      const provided=String(body.password||"");
      const a=Buffer.from(provided), b=Buffer.from(password());
      if (username!=="admin" || a.length!==b.length || !crypto.timingSafeEqual(a,b)) return json({error:"Kullanıcı adı veya şifre hatalı."},401);
      return json({ok:true},200,{ "set-cookie":authCookie() });
    }
    if (body.action==="logout") return json({ok:true},200,{"set-cookie":clearCookie()});
    if (!validCookie(req)) return json({error:"Oturum sona ermiş. Tekrar giriş yap."},401);
    if (body.action==="saveSettings") {
      const incoming=body.settings||{};
      const settings={
        address:cleanText(incoming.address,300),
        phone:cleanText(incoming.phone,60),
        email:cleanText(incoming.email,160),
        mapQuery:cleanText(incoming.mapQuery,300)
      };
      if (!settings.address || !settings.phone || !settings.email || !settings.mapQuery)
        return json({error:"Adres, telefon, e-posta ve harita araması alanları boş bırakılamaz."},400);
      if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(settings.email))
        return json({error:"Geçerli bir e-posta adresi gir."},400);
      await store.setJSON("settings",settings);
      return json({ok:true,settings});
    }
    const products=await load(store);
    if (body.action==="save") {
      const p=safeProduct(body.product||{});
      if (!p.name || !p.description) return json({error:"Ürün adı ve kısa açıklama zorunludur."},400);
      const idx=products.findIndex(x=>x.id===p.id);
      if (idx>=0) products[idx]=p; else { p.id=p.id || crypto.randomUUID(); products.push(p); }
      await store.setJSON("products",products);
      return json({ok:true,products});
    }
    if (body.action==="delete") {
      const next=products.filter(p=>p.id!==body.id);
      await store.setJSON("products",next);
      return json({ok:true,products:next});
    }
    if (body.action==="list") return json({ok:true,products});
    if (body.action==="upload") {
      const data=String(body.data||"");
      const match=data.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
      if (!match) return json({error:"JPG, PNG veya WebP dosyası seç."},400);
      const bytes=Buffer.from(match[2],"base64");
      if (bytes.length>MAX_IMAGE_BYTES) return json({error:"Fotoğraf en fazla 2 MB olabilir."},413);
      return json({ok:true,data});
    }
  }
  return json({error:"İstek desteklenmiyor."},405);
};
