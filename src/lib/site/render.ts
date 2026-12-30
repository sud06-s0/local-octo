// src/lib/site/render.ts
// Renders SiteContent to one self-contained, mobile-responsive HTML page (inline CSS, a little vanilla JS).
// No DOM APIs here, so the same function runs on the server for hosting (supabase/functions/hosting): there it also
// renders the blog pages (/blog, /blog/<slug>) and a 404 page in the same template, plus canonical / noindex tags.
// editable = true adds section outlines + "Edit …" buttons that post { lo: 'select', section } to the parent (editor).

import type { Img, SectionId, SiteContent } from './types'
import { SECTION_LABELS } from './types'
import { THEMES, type Theme } from './themes'
import { hasPolicies, policiesOf, POLICY_LABEL, POLICY_SLUG } from './policy'
import { serviceLinks, serviceName, textKey, type MapPage } from './services'

const esc = (s: unknown) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
const url = (u: unknown) => {
  const s = String(u ?? '').trim()
  return /^(https?:|tel:|mailto:|#|\/)/i.test(s) ? esc(s) : ''
}
const tel = (p: string) => p.replace(/[^\d+]/g, '')
const stars = (n: number) => '★★★★★'.slice(0, Math.round(n)) + '☆☆☆☆☆'.slice(0, 5 - Math.round(n))
const initial = (s: string) => esc((s.trim()[0] ?? '?').toUpperCase())

function hexToRgb(hex: string) {
  const m = hex.replace('#', '').match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i)
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null
}
function readableOn(hex: string) {
  const rgb = hexToRgb(hex)
  if (!rgb) return '#ffffff'
  const [r, g, b] = rgb.map((v) => v / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6 ? '#111111' : '#ffffff'
}

// Hosted sites with Cloudflare image resizing on: photos are served at the size the screen needs, as WebP/AVIF
// (/cdn-cgi/image/…), with a srcset so phones download small files. Off (editor, download, not enabled): the original.
let RESIZE = false
const sized = (u: string, w: number) => (RESIZE && /^https:\/\//i.test(u) ? `/cdn-cgi/image/width=${w},quality=72,format=auto,fit=scale-down/${u}` : u)
function img(i: Img | null | undefined, cls = '', loading: 'lazy' | 'eager' = 'lazy', w = 800) {
  if (!i?.url) return ''
  const src = String(i.url)
  const set = RESIZE && /^https:\/\//i.test(src) ? ` srcset="${[Math.round(w / 2), w, w * 2].map((x) => `${esc(sized(src, x))} ${x}w`).join(', ')}" sizes="(max-width: 860px) 100vw, ${w}px"` : ''
  return `<img src="${esc(sized(url(src) ? src : '', w))}"${set} alt="${esc(i.alt)}" class="${cls}" loading="${loading}" decoding="async"${loading === 'eager' ? ' fetchpriority="high"' : ''}>`
}

function css(t: Theme, primary: string) {
  const onP = primary === t.primary ? t.onPrimary : readableOn(primary)
  const eyebrow = t.eyebrowCase === 'upper' ? 'text-transform:uppercase;letter-spacing:.16em;font-size:.78rem;' : 'font-size:.95rem;'
  return `
:root{--bg:${t.bg};--alt:${t.alt};--surface:${t.surface};--text:${t.text};--muted:${t.muted};--p:${primary};--onp:${onP};--accent:${t.accent};--line:${t.line};--r:${t.radius}px;--shadow:${t.shadow};--hf:${t.heading};--bf:${t.body};--hw:${t.headingWeight}}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--bg);color:var(--text);font-family:var(--bf);font-size:17px;line-height:1.65;-webkit-text-size-adjust:100%}
img{max-width:100%;display:block}a{color:inherit}
.wrap{width:min(1180px,100% - 40px);margin-inline:auto}
h1,h2,h3{font-family:var(--hf);font-weight:var(--hw);line-height:1.15;margin:0 0 .5em;letter-spacing:${t.id === 'elegant' ? '0' : '-.01em'}}
h1{font-size:clamp(2.1rem,5.4vw,3.6rem)}h2{font-size:clamp(1.7rem,3.6vw,2.5rem)}h3{font-size:1.2rem}
p{margin:0 0 1em}.muted{color:var(--muted)}
.eyebrow{display:inline-flex;align-items:center;gap:.5em;color:var(--p);font-weight:700;margin-bottom:.9em;${eyebrow}}
${t.dark ? '' : `.eyebrow{color:${t.id === 'elegant' ? t.accent : 'var(--p)'}}`}
section{padding:clamp(56px,8vw,96px) 0;position:relative}section.alt{background:var(--alt)}
.head{max-width:720px;margin-bottom:clamp(28px,4vw,44px)}${t.heroLayout === 'centered' || t.id === 'elegant' ? '.head{margin-inline:auto;text-align:center}' : ''}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:.55em;background:var(--p);color:var(--onp);text-decoration:none;font-weight:700;padding:.85em 1.5em;border-radius:${t.radius >= 20 ? '999px' : 'calc(var(--r) / 1.5)'};border:2px solid var(--p);transition:transform .15s,opacity .15s;font-family:var(--bf);font-size:1rem;cursor:pointer}
.btn:hover{transform:translateY(-1px);opacity:.92}.btn.ghost{background:transparent;color:var(--p)}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);box-shadow:var(--shadow);overflow:hidden}
/* header */
.hdr{position:sticky;top:0;z-index:50;background:${t.headerStyle === 'dark' ? 'rgba(15,17,21,.92)' : `color-mix(in srgb, ${t.bg} 92%, transparent)`};backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
.hdr .wrap{display:flex;align-items:center;gap:20px;min-height:76px}
.brand{display:flex;align-items:center;gap:12px;text-decoration:none;min-width:0}
.brand img{height:48px;width:auto;max-width:120px;object-fit:contain;border-radius:10px;background:#fff;padding:3px}
.brand b{font-family:var(--hf);font-size:1.15rem;line-height:1.2;font-weight:var(--hw)}
.nav{display:flex;flex-wrap:wrap;gap:4px 20px;margin-left:auto;align-items:center}
.nav a{text-decoration:none;font-weight:500;font-size:.98rem;opacity:.85}.nav a:hover{opacity:1;color:var(--p)}
.hdr .btn{padding:.65em 1.2em;white-space:nowrap}.nav a{white-space:nowrap}
.burger{display:none;margin-left:auto;background:none;border:1px solid var(--line);border-radius:10px;padding:8px 10px;color:var(--text);font-size:1.2rem;cursor:pointer}
@media(max-width:1120px){.nav{display:none;position:absolute;left:0;right:0;top:100%;flex-direction:column;align-items:stretch;gap:0;background:var(--surface);border-bottom:1px solid var(--line);padding:8px 20px 16px}
.nav.open{display:flex}.nav a{padding:12px 0;border-bottom:1px solid var(--line)}.burger{display:block;margin-left:0}.hdr .btn.call{margin-left:auto}}
@media(max-width:640px){.hdr .btn.call{display:none}.burger{margin-left:auto}}
/* hero */
.hero{padding-top:clamp(40px,6vw,80px)}
.hero .grid{display:grid;grid-template-columns:1.05fr 1fr;gap:clamp(28px,5vw,64px);align-items:center}
.hero p.lead{font-size:1.12rem;color:var(--muted);max-width:560px}
.badges{display:flex;flex-wrap:wrap;gap:10px;margin-top:22px;padding:0;list-style:none}
.badges li{border:1px solid var(--line);background:var(--surface);border-radius:999px;padding:.4em .9em;font-size:.88rem;font-weight:600}
.badges li::before{content:"✓ ";color:var(--p)}
.hero-img img{width:100%;aspect-ratio:4/4.3;object-fit:cover;border-radius:${t.id === 'warm' ? '120px 22px 120px 22px' : 'var(--r)'};box-shadow:var(--shadow)}
.hero.overlay{padding:0;min-height:clamp(520px,82vh,760px);display:flex;align-items:center;color:#fff}
.hero.overlay .bgimg{position:absolute;inset:0}.hero.overlay .bgimg img{width:100%;height:100%;object-fit:cover}
.hero.overlay .bgimg::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,rgba(0,0,0,.82),rgba(0,0,0,.35))}
.hero.overlay .wrap{position:relative;z-index:1;padding:90px 0}.hero.overlay p.lead{color:#e8e8ea}.hero.overlay .badges li{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.2)}
.hero.centered{text-align:center}.hero.centered p.lead{margin-inline:auto}.hero.centered .badges{justify-content:center}
.hero.centered .hero-img{margin-top:40px}.hero.centered .hero-img img{aspect-ratio:16/7;border-radius:var(--r)}
.hero.stacked .hero-img img{aspect-ratio:16/6.5;border-radius:0}.hero.stacked .txt{text-align:center;max-width:820px;margin:40px auto 0}.hero.stacked p.lead{margin-inline:auto}.hero.stacked .badges{justify-content:center}
@media(max-width:860px){.hero .grid{grid-template-columns:1fr}.hero-img img{aspect-ratio:4/3;border-radius:var(--r)}.hero.centered .hero-img img,.hero.stacked .hero-img img{aspect-ratio:4/3}}
/* about */
.two{display:grid;grid-template-columns:1fr 1.4fr;gap:clamp(28px,5vw,72px);align-items:start}
.two .pic img{border-radius:var(--r);aspect-ratio:4/5;object-fit:cover;width:100%}
@media(max-width:860px){.two{grid-template-columns:1fr}}
/* cards grid */
.grid3{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:24px}
.svc img{width:100%;aspect-ratio:16/10;object-fit:cover}.svc .body{padding:22px}.svc p{color:var(--muted);margin:0}
/* gallery */
.gal{display:grid;grid-template-columns:repeat(4,1fr);gap:14px}
.gal img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:calc(var(--r) * .7)}
.gal [data-page]{display:contents}.gal [hidden]{display:none}
.pager{display:flex;justify-content:center;gap:10px;margin-top:26px}
.pager button{width:42px;height:42px;border-radius:999px;border:1px solid var(--line);background:var(--surface);color:var(--text);font-weight:700;cursor:pointer}
.pager button.on{background:var(--p);color:var(--onp);border-color:var(--p)}
@media(max-width:860px){.gal{grid-template-columns:repeat(2,1fr)}}
/* areas */
.chips{display:flex;flex-wrap:wrap;gap:10px;padding:0;list-style:none}
.chips li{background:var(--surface);border:1px solid var(--line);border-radius:999px;padding:.5em 1em;font-weight:600;font-size:.95rem}
.chips li::before{content:"📍 ";font-size:.85em}
/* reviews */
.row4,.rv{display:grid;grid-template-columns:repeat(auto-fill,minmax(max(230px,calc((100% - 60px)/4)),1fr));gap:20px}
.rv .card{padding:22px}
@media(max-width:640px){.rv{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:14px}.rv .card{flex:0 0 85%;scroll-snap-align:start}}
.rv .who{display:flex;gap:12px;align-items:center;margin-bottom:10px}
.rv .av{width:44px;height:44px;border-radius:999px;object-fit:cover;background:var(--p);color:var(--onp);display:flex;align-items:center;justify-content:center;font-weight:700}
.rv small{color:var(--muted)}.rv .st{color:#f5a524;letter-spacing:2px;margin-bottom:8px}
.rv p{display:-webkit-box;-webkit-line-clamp:6;-webkit-box-orient:vertical;overflow:hidden;color:var(--muted)}
.score{display:flex;align-items:center;gap:12px;margin-bottom:22px}.score b{font-size:2.2rem;font-family:var(--hf)}
/* faqs */
.faq{max-width:860px}${t.heroLayout === 'centered' || t.id === 'elegant' ? '.faq{margin-inline:auto}' : ''}
.faq details{border-bottom:1px solid var(--line);padding:18px 0}.faq summary{cursor:pointer;font-weight:700;font-size:1.06rem;list-style:none;display:flex;justify-content:space-between;gap:16px}
.faq summary::after{content:"+";color:var(--p);font-size:1.4rem;line-height:1}.faq details[open] summary::after{content:"−"}
.faq details p{margin:12px 0 0;color:var(--muted)}
/* news */
.news img{width:100%;aspect-ratio:16/10;object-fit:cover}.news .body{padding:20px}.news small{color:var(--muted)}.news p{color:var(--muted);display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.news a.more{color:var(--p);font-weight:700;text-decoration:none}
/* contact */
.contact{display:grid;grid-template-columns:1fr 1fr;gap:28px}
.form{padding:26px;display:grid;gap:14px}.form input,.form textarea{width:100%;border:1px solid var(--line);border-radius:calc(var(--r) / 2);padding:13px 14px;font:inherit;background:${t.dark ? '#0f1115' : '#fff'};color:var(--text)}
.info{padding:26px}.info p{margin:0 0 14px}.info b{display:block;font-size:.85rem;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.map{margin-top:28px;border-radius:var(--r);overflow:hidden;border:1px solid var(--line)}.map iframe{display:block;width:100%;height:340px;border:0}
@media(max-width:860px){.contact{grid-template-columns:1fr}}
/* footer */
footer{background:${t.dark ? '#0a0c10' : t.id === 'elegant' ? '#141414' : `color-mix(in srgb, ${primary} 14%, ${t.bg})`};color:${t.dark || t.id === 'elegant' ? '#e7e7e7' : 'var(--text)'};padding:56px 0 28px;font-size:.95rem}
footer .cols{display:flex;flex-wrap:wrap;gap:32px 40px}footer .cols>div{flex:1 1 160px;min-width:0}footer .cols>div:first-child{flex:1.6 1 260px}footer a{text-decoration:none;opacity:.85}footer a:hover{opacity:1}
footer .copy{margin-top:36px;padding-top:18px;border-top:1px solid ${t.dark || t.id === 'elegant' ? '#2a2a2a' : 'var(--line)'};opacity:.75;font-size:.85rem}
footer ul{list-style:none;padding:0;margin:0;display:grid;gap:6px}
@media(max-width:760px){footer .cols{flex-direction:column}}
.callbar{display:none}@media(max-width:640px){.callbar{display:flex;position:fixed;left:12px;right:12px;bottom:12px;z-index:60;justify-content:center;box-shadow:0 10px 30px rgba(0,0,0,.25)}body{padding-bottom:76px}}
`
}

const EDIT_CSS = `
[data-section]{position:relative}
[data-section]:hover{outline:2px solid #9b30d9;outline-offset:-2px}
[data-section].lo-sel{outline:3px solid #9b30d9;outline-offset:-3px}
.lo-edit{position:absolute;top:14px;right:14px;z-index:70;background:#fff;color:#9b30d9;border:1.5px solid #9b30d9;border-radius:999px;padding:6px 14px;font:600 13px Inter,system-ui,sans-serif;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.15);opacity:0;transition:opacity .15s}
[data-section]:hover>.lo-edit,[data-section].lo-sel>.lo-edit{opacity:1}
.callbar{display:none!important}
`
const EDIT_JS = `
document.addEventListener('click',function(e){var b=e.target.closest('.lo-edit');var a=e.target.closest('a');if(a&&!b){var h=a.getAttribute('href')||'';e.preventDefault();if(h.charAt(0)==='#'){var t=document.getElementById(h.slice(1));if(t)t.scrollIntoView({behavior:'smooth',block:'start'})}else if(h.charAt(0)==='/'){parent.postMessage({lo:'nav',href:h},'*')}}
if(b){e.preventDefault();e.stopPropagation();parent.postMessage({lo:'select',section:b.getAttribute('data-s')},'*')}});
window.addEventListener('message',function(e){if(!e.data||e.data.lo!=='highlight')return;document.querySelectorAll('.lo-sel').forEach(function(x){x.classList.remove('lo-sel')});var el=document.querySelector('[data-section="'+e.data.section+'"]');if(el){el.classList.add('lo-sel');if(e.data.scroll)el.scrollIntoView({behavior:'smooth',block:'start'})}});
document.querySelectorAll('form').forEach(function(f){f.addEventListener('submit',function(e){e.preventDefault()})});
`
const BLOG_CSS = `
.svc-hero{padding:28px 0 48px}.crumbs{font-size:.92rem;color:var(--muted);margin-bottom:14px}.crumbs a{color:var(--p);text-decoration:none}
.svc-grid{display:grid;grid-template-columns:1.1fr .9fr;gap:40px;align-items:center}.svc-hero h1{font-family:var(--hf);font-weight:var(--hw);font-size:clamp(1.9rem,4.5vw,3rem);line-height:1.15;margin:0 0 14px}
.svc-btns{display:flex;flex-wrap:wrap;gap:12px;margin-top:20px}.svc-areas{margin-top:14px}
.facts{padding:24px 26px}.facts h2{margin:0 0 10px;font-family:var(--hf);font-size:1.4rem}.facts ul{margin:0;padding-left:20px}.facts li{margin:6px 0;font-size:1.05rem}
.svc-links li::before{content:none}.svc-sec .article h2:first-child{margin-top:0}.chips a{color:inherit;text-decoration:none}.svc h3 a{color:inherit;text-decoration:none}.svc .more{display:inline-block;margin-top:10px;color:var(--p);font-weight:700;text-decoration:none}
.map-tap{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;width:100%;height:180px;border:0;background:var(--alt);color:var(--text);font:inherit;cursor:pointer}.map-tap span{font-weight:700;font-size:1.1rem;color:var(--p)}
section.svc-sec{padding:56px 0}.svc-sec .article{max-width:780px}
@media(max-width:860px){.svc-grid{grid-template-columns:1fr;gap:22px}.svc-hero{padding:14px 0 28px}.svc-hero .hero-img img{aspect-ratio:16/10}section.svc-sec{padding:32px 0}.svc-sec .head{margin-bottom:18px}.svc-btns .btn{flex:1;text-align:center}}
.dd{position:relative}.dd>a::after{content:' ▾';font-size:.8em}
.dd-m{display:none;position:absolute;top:100%;left:-14px;min-width:250px;max-width:320px;background:var(--surface);border:1px solid var(--line);border-radius:12px;box-shadow:0 14px 34px rgba(0,0,0,.14);padding:8px;z-index:60}
.dd:hover .dd-m,.dd:focus-within .dd-m{display:block}.nav .dd-m a{display:block;padding:9px 12px;border-radius:8px;white-space:normal;opacity:1;line-height:1.35}.nav .dd-m a:hover{background:var(--alt)}
@media(max-width:1120px){.dd-m{display:block;position:static;border:0;box-shadow:none;padding:0 0 0 16px;min-width:0;max-width:none;background:none}.dd>a{display:block}.dd>a::after{content:''}.nav .dd-m a{padding:10px 0;border-radius:0;font-size:.94rem}}
.pagehead .lead{max-width:760px;font-size:1.1rem;color:var(--muted);margin:12px 0 0}.svc-more{margin-top:28px}
.pagehead{padding:34px 0 6px}.pagehead h1{font-family:var(--hf);font-weight:var(--hw);font-size:clamp(1.8rem,4vw,2.6rem);line-height:1.15;margin:0}
.seeall{margin-top:22px;text-align:center}.cta-band{padding:48px 0;text-align:center}.cta-band h2{font-family:var(--hf);font-weight:var(--hw);margin:0 0 8px}.cta-band .svc-btns{justify-content:center;margin-top:16px}
.blogpage{padding:56px 0 72px}.post-card{display:block;color:inherit;text-decoration:none}.post-card .more{color:var(--p);font-weight:700}
.article{max-width:780px}.article h1{font-family:var(--hf);font-weight:var(--hw);font-size:clamp(1.9rem,4vw,2.7rem);line-height:1.2;margin:14px 0 6px}
.article h2{font-family:var(--hf);font-weight:var(--hw);font-size:1.45rem;margin:30px 0 8px}.article ol{padding-left:22px}.article p,.article li{font-size:1.07rem;line-height:1.75}.article ul{padding-left:22px}
.article .hero-pic{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:var(--r);margin:20px 0 10px}.article .back{color:var(--p);font-weight:700;text-decoration:none}
`
const SITE_JS = `
document.querySelectorAll('.map-tap').forEach(function(b){b.addEventListener('click',function(){var f=document.createElement('iframe');f.src=b.getAttribute('data-map');f.title='Map';f.loading='lazy';f.referrerPolicy='no-referrer-when-downgrade';b.replaceWith(f)})});
document.querySelectorAll('form[data-lo-form]').forEach(function(f){f.addEventListener('submit',function(e){if(document.body.hasAttribute('data-lo-edit'))return;e.preventDefault();var m=f.querySelector('.form-msg'),b=f.querySelector('button[type=submit]'),d={};new FormData(f).forEach(function(v,k){d[k]=String(v)});d.page=location.pathname;b.disabled=true;m.textContent='Sending…';fetch('/__enquiry',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(d)}).then(function(r){return r.json()}).then(function(r){if(r&&r.ok){f.reset();m.textContent='Thank you! We will get back to you soon.'}else{m.textContent=(r&&r.error)||'Could not send. Please call us instead.'}}).catch(function(){m.textContent='Could not send. Please call us instead.'}).finally(function(){b.disabled=false})})});
var bg=document.querySelector('.burger'),nv=document.querySelector('.nav');if(bg&&nv){bg.addEventListener('click',function(){nv.classList.toggle('open')});nv.querySelectorAll('a').forEach(function(a){a.addEventListener('click',function(){nv.classList.remove('open')})})}
document.querySelectorAll('.pager').forEach(function(p){var g=p.previousElementSibling;p.addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;var n=b.getAttribute('data-go');g.querySelectorAll('[data-page]').forEach(function(x){x.hidden=x.getAttribute('data-page')!==n});p.querySelectorAll('button').forEach(function(x){x.classList.toggle('on',x===b)})})});
`

export interface BlogCard {
  slug: string
  title: string
  excerpt: string
  image_url: string | null
  published_at: string
}
export interface BlogArticle {
  slug: string
  title: string
  meta_description: string
  body: string
  image_url: string | null
  published_at: string
}
/** What a service's page adds to the website's own text: the Content Map page (written text, facts, answers, areas)
 *  and the photos and reviews that are about this service. */
export interface ServicePage {
  slug: string
  service: string
  areas: string[]
  title: string
  meta: string
  h1: string
  intro: string
  sections: { heading: string; body: string }[]
  /** The website text this one was compared with and is better than (textKey): then it goes first. Changed since: no more. */
  beats?: string
  facts: string[]
  faqs: { q: string; a: string }[]
  reviews: { author: string; photo?: string; date?: string; rating: number; text: string }[]
  photos: Img[]
  /** The first n photos show this service; the rest are the business's other photos. */
  own: number
  /** Synced from the Content Map: the page shows only what is chosen there (text, photos, reviews, questions) */
  only?: boolean
  cta: { label: string; url: string } | null
}
export type SitePage =
  | { kind: 'home' }
  | { kind: 'section'; id: SectionId }
  | { kind: 'blog'; posts: BlogCard[] }
  | { kind: 'post'; post: BlogArticle }
  /** A page added in the editor: /<slug> */
  | { kind: 'custom'; slug: string }
  /** One service's page. index = its service card (-1 = only in the Content Map); page = what the map, photos and reviews add. */
  | { kind: 'service'; index: number; page: ServicePage | null }
  | { kind: 'policy' }
  | { kind: 'notfound' }

/** Each menu item has its own page (the home page shows a short version of each with "See all"). */
export const PAGE_SLUG: Record<Exclude<SectionId, 'hero'>, string> = {
  about: 'about',
  services: 'services',
  gallery: 'gallery',
  areas: 'service-areas',
  reviews: 'reviews',
  faqs: 'faqs',
  news: 'news',
  contact: 'contact',
}
/** Before any change in Menu & footer: everything shows, except the service pages in the footer (as before) */
export const NAV_DEFAULT = { hideHeader: [] as string[], hideFooter: ['svc-pages'] }
/** Addresses a page added in the editor can't use */
export const RESERVED_SLUGS = ['blog', POLICY_SLUG, 'services', 'robots-txt', 'sitemap-xml', 'enquiry', 'index', ...Object.values(PAGE_SLUG)]
/** A free address for a new page from its title */
export const customSlug = (title: string, taken: string[]) => {
  const base = slugify(title)
  let s = RESERVED_SLUGS.includes(base) ? `${base}-page` : base
  for (let n = 2; taken.includes(s); n++) s = `${base}-${n}`
  return s
}
export const slugify = (t: string) =>
  String(t ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'service'
/** Address of each website service's page (/services/<slug>), same order as content.services.items. */
export const serviceSlugs = (c: SiteContent): string[] => {
  const seen = new Map<string, number>()
  return (c.services?.items ?? []).map((i) => {
    const base = slugify(i.title)
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    return n > 1 ? `${base}-${n}` : base
  })
}
/** '/services/preschool-programme' → index of that service, else -1 */
export const serviceIndexForPath = (c: SiteContent, path: string): number => {
  const m = path.replace(/\/+$/, '').toLowerCase().match(/^\/services\/([a-z0-9-]+)$/)
  return m ? serviceSlugs(c).indexOf(m[1]) : -1
}
/** '/services' → 'services' (the section), else null */
export const sectionForPath = (path: string): Exclude<SectionId, 'hero'> | null => {
  const slug = path.replace(/^\/+|\/+$/g, '').toLowerCase()
  return ((Object.keys(PAGE_SLUG) as Exclude<SectionId, 'hero'>[]).find((k) => PAGE_SLUG[k] === slug) ?? null)
}

/** What a section is about, by its heading ('' = something else): the same subject isn't written about twice on a page. */
const topicOf = (h: string) =>
  /\bwho\b|\bsuits?\b|right for/i.test(h) ? 'who' : /\bwhy\b|choose/i.test(h) ? 'why' : /\bhow\b|expect|typical|process|steps|\bday\b|\bvisit\b/i.test(h) ? 'how' : /what|includ|about|overview/i.test(h) ? 'what' : ''

export interface RenderOpts {
  editable?: boolean
  page?: SitePage
  /** Adds a Blog link to the menu (the site has articles). */
  hasBlog?: boolean
  /** Full URL of this page on its live domain. */
  canonical?: string
  /** Preview address: keep it out of Google. */
  noindex?: boolean
  /** Latest articles (Blog menu). */
  posts?: BlogCard[]
  /** Pages written from the Content Map: a service's page has their address (services.ts). */
  services?: MapPage[]
  /** Cloudflare image resizing is on for this site: smaller, modern-format photos. */
  resize?: boolean
}

/** Newest first by the date shown on the item ("30 Nov 2026"); without a date: at the end, in their order. */
const newestFirst = <T extends { date?: string }>(xs: T[]): T[] => {
  const at = (x: T) => Date.parse(String(x.date ?? '').replace(/,/g, '').replace(/([a-z]{3})[a-z]*/i, '$1')) || 0
  return [...xs].sort((a, b) => at(b) - at(a))
}
/** How many reviews, updates and articles the home page shows: one row */
const HOME_ROW = 4
const dayLabel = (iso: string) => {
  const d = new Date(iso)
  return isNaN(+d) ? '' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })
}
/** Article text: paragraphs (blank line), "## " subheadings, "- " bullets, "1. " numbered points. Escaped.
 *  keepLines (pages added in the editor): a single line break stays a line break, as typed. */
export function articleBody(text: string, keepLines = false) {
  let out = ''
  const clean = String(text ?? '')
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/\u00a0/g, ' ')
  for (const block of clean.split(/\n\s*\n/)) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean)
    let para: string[] = []
    let list: string[] = []
    let ol: string[] = []
    let olStart = 1
    const flushPara = () => {
      if (para.length) out += `<p>${para.map(esc).join(keepLines ? '<br>' : ' ')}</p>`
      para = []
    }
    const flushLists = () => {
      if (list.length) out += `<ul>${list.map((l) => `<li>${esc(l).replace(/\n/g, '<br>')}</li>`).join('')}</ul>`
      if (ol.length) out += `<ol${olStart !== 1 ? ` start="${olStart}"` : ''}>${ol.map((l) => `<li>${esc(l).replace(/\n/g, '<br>')}</li>`).join('')}</ol>`
      list = []
      ol = []
    }
    for (const l of lines) {
      if (/^#{1,6}\s+/.test(l)) {
        flushPara()
        flushLists()
        out += `<h2>${esc(l.replace(/^#{1,6}\s+/, ''))}</h2>`
      } else if (/^[-*•]\s+/.test(l)) {
        flushPara()
        if (ol.length) flushLists()
        list.push(l.replace(/^[-*•]\s+/, ''))
      } else if (/^\d{1,3}[.)]\s+/.test(l)) {
        flushPara()
        if (list.length) flushLists()
        if (!ol.length) olStart = parseInt(l, 10) || 1
        ol.push(l.replace(/^\d{1,3}[.)]\s+/, ''))
      } else if (ol.length || list.length) {
        // A line right under a point continues that point
        const cur = ol.length ? ol : list
        cur[cur.length - 1] += keepLines ? `\n${l}` : ` ${l}`
      } else {
        para.push(l)
      }
    }
    flushPara()
    flushLists()
  }
  return out
}

/** One page without the website's header and footer, for a page code on the client's own website (public/widget.js puts it
 *  in a Shadow DOM, so the css is written for that). */
export interface PagePart {
  title: string
  description: string
  css: string
  html: string
  /** Google Fonts address; '' = the website's own font */
  fonts: string
  ld: unknown[]
}
/** links: addresses of pages that are really on the client's website ('/contact' → 'https://…'); other links are left out. */
export function renderPart(c: SiteContent, opts: RenderOpts & { links?: Record<string, string>; siteFont?: boolean } = {}): PagePart {
  const p = buildPage(c, opts).part
  const css = p.css
    .replace(':root{', ':host{all:initial;display:block;font-family:inherit;')
    .replace('html{scroll-behavior:smooth}body{', '.lo-page{')
    .replace('body{padding-bottom:76px}', '')
    // The client's website can have its own base size: fixed sizes instead of rem
    .replace(/(\d*\.?\d+)rem\b/g, (_, n) => `${+(Number(n) * 16).toFixed(2)}px`)
    .replace(/--hf:[^;]*;--bf:[^;]*;/, (m) => (opts.siteFont ? '--hf:inherit;--bf:inherit;' : m))
  const hasForm = p.html.includes('data-lo-form')
  const html = p.html
    .replace(/<nav class="crumbs"[^]*?<\/nav>/g, '')
    .replace(/<a ([^>]*?)href="(\/[^"]*)"([^>]*)>([^]*?)<\/a>/g, (_, a, href, z, inner) => {
      const to = opts.links?.[href] ?? (href === '/contact' && hasForm ? '#contact' : '')
      if (to) return `<a ${a}href="${esc(to)}"${z}>${inner}</a>`
      return /class="[^"]*\b(btn|more|back)\b/.test(a + z) ? '' : `<span ${a}${z}>${inner}</span>`
    })
  return { title: p.title, description: p.description, css, html, fonts: opts.siteFont ? '' : p.fonts, ld: p.ld }
}

export function renderSite(c: SiteContent, opts: RenderOpts = {}): string {
  return buildPage(c, opts).html
}
function buildPage(c: SiteContent, opts: RenderOpts): { html: string; part: PagePart } {
  const page: SitePage = opts.page ?? { kind: 'home' }
  RESIZE = !!opts.resize && !opts.editable
  const home = page.kind === 'home'
  // Menu items open their own page (/about, /services …); the home page has a short version of each
  const to = (id: string) => (id === 'hero' ? '/' : `/${PAGE_SLUG[id as Exclude<SectionId, 'hero'>] ?? id}`)
  const short = home // home page: first few items + "See all" to the full page
  const seeAll = (id: SectionId, label: string, more: boolean) =>
    short && more ? `<p class="seeall"><a class="btn ghost" href="${to(id)}">${esc(label)} →</a></p>` : ''
  const t = THEMES[c.template] ?? THEMES.warm
  const primary = /^#[0-9a-f]{6}$/i.test(c.brand.primary) ? c.brand.primary : t.primary
  const b = c.brand
  const ed = !!opts.editable
  const editBtn = (id: string) => (ed ? `<button class="lo-edit" data-s="${id}" type="button">Edit ${esc(SECTION_LABELS[id as SectionId] ?? id)}</button>` : '')
  const visible = (id: SectionId) => !c.hidden.includes(id)
  const shown = c.order.filter(visible)
  let altToggle = false
  const sec = (id: SectionId, inner: string, extraCls = '') => {
    altToggle = id === 'hero' ? false : !altToggle
    const cls = [id === 'hero' ? 'hero' : '', altToggle && id !== 'hero' ? 'alt' : '', extraCls].filter(Boolean).join(' ')
    return `<section id="${id}" class="${cls}" data-section="${id}">${editBtn(id)}${inner}</section>`
  }
  const head = (s: { eyebrow?: string; title?: string; subtitle?: string }) =>
    `<div class="head">${s.eyebrow ? `<div class="eyebrow">${esc(s.eyebrow)}</div>` : ''}${s.title ? `<h2>${esc(s.title)}</h2>` : ''}${s.subtitle ? `<p class="muted">${esc(s.subtitle)}</p>` : ''}</div>`
  const callHref = b.phone ? `tel:${tel(b.phone)}` : to('contact')
  const slugs = serviceSlugs(c)
  // Every service has one page, with one address
  const svcLinks = serviceLinks(c, opts.services ?? [], slugs).links
  const svcHref = (k: number) => svcLinks.find((l) => l.index === k)?.href ?? '' // '' = no page yet
  const mapOnly = svcLinks.filter((l) => l.index < 0)
  // Synced from the Content Map: its services are the cards, here and on the home page. Before that: the website's own
  const synced = svcLinks.some((l) => l.map?.synced)

  // Other pages don't repeat the home page's photos: they take photos the home page doesn't show
  const homeUsed = new Set(
    [c.hero.image, c.about.image, ...(synced ? svcLinks.map((l) => l.map?.photo) : c.services.items.map((i) => i.image)), c.areas.image, ...c.gallery.images.slice(0, 8), ...newestFirst(c.news.items).slice(0, HOME_ROW).map((i) => i.image)]
      .filter((i): i is Img => !!i?.url)
      .map((i) => i.url),
  )
  const allPics: Img[] = []
  for (const i of [...c.gallery.images, ...c.services.items.map((x) => x.image), c.about.image, c.areas.image, c.hero.image, ...c.news.items.map((x) => x.image)])
    if (i?.url && !allPics.some((x) => x.url === i.url)) allPics.push(i)
  let spare = allPics.filter((i) => !homeUsed.has(i.url))
  if (page.kind === 'service') {
    // A service's page: photos whose description mentions the service first, then a different set per service
    const words = String(c.services.items[page.index]?.title ?? '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3)
    const hit = (i: Img) => words.some((w) => i.alt.toLowerCase().includes(w))
    const rest = spare.filter((i) => !hit(i))
    const k = rest.length ? (page.index * 3) % rest.length : 0
    spare = [...spare.filter(hit), ...rest.slice(k), ...rest.slice(0, k)]
  }
  const usedHere = new Set<string>()
  let spareAt = 0
  const pic = (orig: Img | null | undefined): Img | null => {
    if (home || !orig) return orig ?? null
    for (let n = 0; n < spare.length; n++) {
      const x = spare[(spareAt + n) % spare.length]
      if (!usedHere.has(x.url)) {
        spareAt += n + 1
        usedHere.add(x.url)
        return x
      }
    }
    // Not enough photos: at least a different one from the home page's
    const x = allPics.find((i) => i.url !== orig.url && !usedHere.has(i.url)) ?? orig
    usedHere.add(x.url)
    return x
  }

  const dd = (href: string, label: string, links: { href: string; label: string }[]) =>
    links.length ? `<div class="dd"><a href="${href}">${esc(label)}</a><div class="dd-m">${links.map((l) => `<a href="${esc(l.href)}">${esc(l.label)}</a>`).join('')}</div></div>` : `<a href="${href}">${esc(label)}</a>`
  // Which links the header menu and the footer show (the pages exist either way)
  const inHeader = (k: string) => !(c.nav?.hideHeader ?? []).includes(k)
  const inFooter = (k: string) => !(c.nav?.hideFooter ?? NAV_DEFAULT.hideFooter).includes(k)
  const nav =
    shown
      .filter((id) => id !== 'hero' && inHeader(id))
      .map((id) =>
        id === 'services'
          ? dd(to(id), SECTION_LABELS[id], inHeader('svc-pages') ? svcLinks.map((l) => ({ href: l.href, label: l.title })) : [])
          : `<a href="${to(id)}">${esc(id === 'news' ? 'News' : SECTION_LABELS[id])}</a>`,
      )
      .join('') +
    (c.customPages ?? []).filter((p) => p.inMenu).map((p) => `<a href="/${esc(p.slug)}">${esc(p.title)}</a>`).join('') +
    (opts.hasBlog && inHeader('blog')
      ? dd('/blog', 'Blog', [...(opts.posts ?? []).slice(0, 6).map((p) => ({ href: `/blog/${p.slug}`, label: p.title })), ...((opts.posts ?? []).length ? [{ href: '/blog', label: 'All articles →' }] : [])])
      : '')

  const parts: Record<SectionId, () => string> = {
    hero: () => {
      const h = c.hero
      const txt = `${h.eyebrow ? `<div class="eyebrow">${esc(h.eyebrow)}</div>` : ''}<h1>${esc(h.title)}</h1>${h.subtitle ? `<p class="lead">${esc(h.subtitle)}</p>` : ''}<a class="btn" href="${callHref}">📞 ${esc(h.ctaLabel || 'Call Now')}</a>${h.badges.length ? `<ul class="badges">${h.badges.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`
      if (t.heroLayout === 'overlay') return sec('hero', `<div class="bgimg">${img(h.image, '', 'eager', 1200)}</div><div class="wrap"><div style="max-width:700px">${txt}</div></div>`, 'overlay')
      if (t.heroLayout === 'centered') return sec('hero', `<div class="wrap"><div style="max-width:820px;margin:0 auto">${txt}</div>${h.image ? `<div class="hero-img">${img(h.image, '', 'eager', 1200)}</div>` : ''}</div>`, 'centered')
      if (t.heroLayout === 'stacked') return sec('hero', `${h.image ? `<div class="hero-img">${img(h.image, '', 'eager', 1200)}</div>` : ''}<div class="wrap"><div class="txt">${txt}</div></div>`, 'stacked')
      return sec('hero', `<div class="wrap grid"><div>${txt}</div>${h.image ? `<div class="hero-img">${img(h.image, '', 'eager', 1200)}</div>` : ''}</div>`)
    },
    about: () => {
      const a = c.about
      return sec(
        'about',
        `<div class="wrap two"><div>${head({ eyebrow: a.eyebrow, title: a.title })}${a.image ? `<div class="pic">${img(pic(a.image), '', 'lazy', 700)}</div>` : ''}</div><div>${(short ? a.paragraphs.slice(0, 2) : [...a.paragraphs, ...(c.pages?.aboutMore ?? [])]).map((p) => `<p>${esc(p)}</p>`).join('')}${seeAll('about', 'More about us', a.paragraphs.length > 2 || !!c.pages?.aboutMore?.length)}</div></div>`,
      )
    },
    services: () => {
      const s = c.services
      if (synced)
        return sec(
          'services',
          `<div class="wrap">${head(s)}<div class="grid3">${(short ? svcLinks.slice(0, 6) : svcLinks)
            .map((l) => {
              const i = s.items[l.index]
              const text = l.map?.intro || i?.text
              return `<article class="card svc">${img(l.map?.photo ?? i?.image, '', 'lazy', 600)}<div class="body"><h3><a href="${esc(l.href)}">${esc(l.title)}</a></h3>${text ? `<p>${esc(text)}</p>` : ''}<a class="more" href="${esc(l.href)}">Learn more →</a></div></article>`
            })
            .join('')}</div>${seeAll('services', 'See all services', svcLinks.length > 6)}</div>`,
        )
      if (!s.items.length && (short || !mapOnly.length)) return ''
      return sec(
        'services',
        `<div class="wrap">${head(s)}<div class="grid3">${(short ? s.items.slice(0, 6) : s.items)
          .map((i, k) => {
          // To its page, once it has one (Content Map → Sync with website)
          const h = svcHref(k)
          return `<article class="card svc">${img(pic(i.image), '', 'lazy', 600)}<div class="body"><h3>${h ? `<a href="${h}">${esc(serviceName(i.title))}</a>` : esc(serviceName(i.title))}</h3><p>${esc(i.text)}</p>${h ? `<a class="more" href="${h}">Learn more →</a>` : ''}</div></article>`
        })
          .join('')}${
          // Services that came in through the Content Map later: on the Services page
          short ? '' : mapOnly.map((l) => `<article class="card svc">${img(l.map?.photo, '', 'lazy', 600)}<div class="body"><h3><a href="${esc(l.href)}">${esc(l.title)}</a></h3>${l.map?.intro ? `<p>${esc(l.map.intro)}</p>` : ''}<a class="more" href="${esc(l.href)}">Learn more →</a></div></article>`).join('')
        }</div>${seeAll('services', 'See all services', s.items.length + mapOnly.length > 6)}</div>`,
      )
    },
    gallery: () => {
      const g = c.gallery
      if (!g.images.length) return ''
      const per = 8
      const pics = short ? g.images.slice(0, 8) : [...g.images.filter((i) => !homeUsed.has(i.url)), ...g.images.filter((i) => homeUsed.has(i.url))]
      const pages = Math.ceil(pics.length / per)
      const grid = [...Array(pages).keys()]
        .map((p) => `<div data-page="${p + 1}"${p ? ' hidden' : ''}>${pics.slice(p * per, p * per + per).map((i) => img(i, '', 'lazy', 400)).join('')}</div>`)
        .join('')
      const pager = pages > 1 ? `<div class="pager">${[...Array(pages).keys()].map((p) => `<button type="button" data-go="${p + 1}"${p ? '' : ' class="on"'}>${p + 1}</button>`).join('')}</div>` : ''
      return sec('gallery', `<div class="wrap">${head(g)}<div class="gal">${grid}</div>${pager}${seeAll('gallery', 'See all photos', g.images.length > 8)}</div>`)
    },
    areas: () => {
      const a = c.areas
      if (!a.places.length) return ''
      return sec(
        'areas',
        `<div class="wrap two">${a.image ? `<div class="pic">${img(pic(a.image))}</div>` : '<div></div>'}<div>${head(a)}<ul class="chips">${(short ? a.places.slice(0, 12) : a.places).map((p) => `<li>${esc(p)}</li>`).join('')}</ul>${seeAll('areas', 'All areas we serve', a.places.length > 12)}</div></div>`,
      )
    },
    reviews: () => {
      const r = c.reviews
      if (!r.items.length) return ''
      const score = r.rating ? `<div class="score"><b>${esc(r.rating.toFixed(1))}</b><div><div style="color:#f5a524;letter-spacing:2px">${stars(r.rating)}</div><small class="muted">${r.count ? `${esc(r.count)} Google reviews` : 'Google reviews'}</small></div></div>` : ''
      return sec(
        'reviews',
        `<div class="wrap">${head(r)}${score}<div class="rv">${newestFirst(r.items).slice(0, short ? HOME_ROW : undefined)
          .map(
            (i) =>
              `<article class="card"><div class="who">${i.photo ? `<img class="av" src="${url(i.photo)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="av">${initial(i.author)}</span>`}<div><b>${esc(i.author)}</b><br><small>${esc(i.date)}</small></div></div><div class="st">${stars(i.rating)}</div><p>${esc(i.text)}</p><small>Google review</small></article>`,
          )
          .join('')}</div>${
          short && r.items.length > HOME_ROW
            ? seeAll('reviews', 'Read more reviews', true)
            : b.reviewUrl
              ? `<p style="margin-top:22px"><a class="btn ghost" href="${url(b.reviewUrl)}" target="_blank" rel="noopener">See all reviews on Google</a></p>`
              : ''
        }</div>`,
      )
    },
    faqs: () => {
      const f = c.faqs
      if (!f.items.length) return ''
      return sec('faqs', `<div class="wrap">${head(f)}<div class="faq">${(short ? f.items.slice(0, 5) : f.items).map((i) => `<details><summary>${esc(i.q)}</summary><p>${esc(i.a)}</p></details>`).join('')}</div>${seeAll('faqs', 'All questions', f.items.length > 5)}</div>`)
    },
    news: () => {
      const n = c.news
      if (!n.items.length) return ''
      return sec(
        'news',
        `<div class="wrap">${head(n)}<div class="row4">${newestFirst(n.items).slice(0, short ? HOME_ROW : undefined)
          .map(
            (i) =>
              `<article class="card news">${img(pic(i.image))}<div class="body">${i.date ? `<small>${esc(i.date)}</small>` : ''}<h3>${esc(i.title)}</h3><p>${esc(i.text)}</p>${i.url ? `<a class="more" href="${url(i.url)}" target="_blank" rel="noopener">Learn more →</a>` : ''}</div></article>`,
          )
          .join('')}</div>${seeAll('news', 'All news', n.items.length > HOME_ROW)}</div>`,
      )
    },
    contact: () => {
      const k = c.contact
      const mapSrc = b.lat != null && b.lng != null ? `https://www.google.com/maps?q=${b.lat},${b.lng}&z=15&output=embed` : b.address ? `https://www.google.com/maps?q=${encodeURIComponent(`${b.name}, ${b.address}`)}&z=15&output=embed` : ''
      return sec(
        'contact',
        `<div class="wrap">${head(k)}<div class="contact"><form class="card form" data-lo-form><input name="company" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px;height:0;width:0;opacity:0"><input name="name" placeholder="Your name" required><input name="phone" type="tel" placeholder="Phone number" required><input name="email" type="email" placeholder="Email (optional)"><textarea name="message" rows="4" placeholder="How can we help?"></textarea><button class="btn" type="submit">Send enquiry</button><p class="form-msg" role="status" style="margin:4px 0 0;font-weight:600"></p></form>
<div class="card info">${b.phone ? `<p><b>Phone</b><a href="tel:${tel(b.phone)}">${esc(b.phone)}</a></p>` : ''}${b.email ? `<p><b>Email</b><a href="mailto:${esc(b.email)}">${esc(b.email)}</a></p>` : ''}${b.address ? `<p><b>Address</b>${esc(b.address)}</p>` : ''}${b.hours.length ? `<p><b>Hours</b>${b.hours.map((h) => `${esc(h.day)}: ${esc(h.time)}`).join('<br>')}</p>` : ''}${k.note ? `<p class="muted">${esc(k.note)}</p>` : ''}</div></div>
${
  mapSrc
    ? ed
      ? `<div class="map"><iframe src="${esc(mapSrc)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" title="Map"></iframe></div>`
      : `<div class="map"><button type="button" class="map-tap" data-map="${esc(mapSrc)}"><span>📍 Show map</span><small>${esc(b.address || b.name)}</small></button></div>`
    : ''
}</div>`,
      )
    },
  }

  const blogCards = (list: BlogCard[], max?: number) =>
    `<div class="row4">${[...list]
      .sort((a, z) => z.published_at.localeCompare(a.published_at))
      .slice(0, max)
      .map(
        (p) =>
          `<a class="card news post-card" href="/blog/${esc(p.slug)}">${p.image_url ? `<img src="${url(p.image_url)}" alt="${esc(p.title)}" loading="lazy" decoding="async">` : ''}<div class="body"><small>${esc(dayLabel(p.published_at))}</small><h3>${esc(p.title)}</h3><p>${esc(p.excerpt)}</p><span class="more">Read more →</span></div></a>`,
      )
      .join('')}</div>`

  let body = ''
  let title = c.seo.title || b.name
  let description = c.seo.description
  let ogImage = c.hero.image?.url ?? ''
  const extraLd: unknown[] = []
  if (page.kind === 'home') {
    // The newest articles: after the updates, else before the contact part
    const ids = c.order.filter(visible)
    const at = ids.includes('news') ? ids.indexOf('news') + 1 : ids.includes('contact') ? ids.indexOf('contact') : ids.length
    const latest = () => {
      if (!opts.posts?.length) return ''
      altToggle = !altToggle
      return `<section id="blog"${altToggle ? ' class="alt"' : ''}><div class="wrap">${head({ eyebrow: 'Blog', title: 'Latest articles' })}${blogCards(opts.posts, HOME_ROW)}<p class="seeall"><a class="btn ghost" href="/blog">All articles →</a></p></div></section>`
    }
    body = [...ids.slice(0, at).map((id) => parts[id]?.() ?? ''), latest(), ...ids.slice(at).map((id) => parts[id]?.() ?? '')].join('\n')
  }
  else if (page.kind === 'section') {
    // One menu item's own page: a heading with the way back home, the full section, then a call / enquiry block
    const id = page.id
    const s = (c[id] ?? {}) as { title?: string; subtitle?: string }
    const label = SECTION_LABELS[id]
    title = `${s.title || label} | ${b.name}${b.city ? `, ${b.city}` : ''}`
    description = s.subtitle || c.seo.description
    body = `<section class="pagehead"><div class="wrap"><nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a> › <span>${esc(label)}</span></nav><h1>${esc(label)}</h1>${c.pages?.intro?.[id] ? `<p class="lead">${esc(c.pages.intro[id] as string)}</p>` : ''}</div></section>
${parts[id]?.() || `<section><div class="wrap"><p class="muted">Nothing here yet.</p></div></section>`}
${
  id === 'contact'
    ? ''
    : `<section class="cta-band"><div class="wrap"><h2>${esc(c.contact.title || `Get in touch with ${b.name}`)}</h2>${c.contact.subtitle ? `<p class="muted">${esc(c.contact.subtitle)}</p>` : ''}<div class="svc-btns">${b.phone ? `<a class="btn" href="${callHref}">📞 Call now</a>` : ''}<a class="btn ghost" href="/contact">Send an enquiry</a></div></div></section>`
}`
    extraLd.push({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: opts.canonical ? new URL('/', opts.canonical).href : undefined },
        { '@type': 'ListItem', position: 2, name: label, item: opts.canonical || undefined },
      ],
    })
    if (id === 'faqs' && c.faqs.items.length) extraLd.push({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: c.faqs.items.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) })
  } else if (page.kind === 'custom') {
    // A page added in the editor, with the text as given
    const cp = (c.customPages ?? []).find((p) => p.slug === page.slug)
    if (cp) {
      title = `${cp.title} | ${b.name}`
      description = cp.body.replace(/^#+\s*/gm, '').replace(/\s+/g, ' ').trim().slice(0, 155)
      if (cp.image) ogImage = cp.image.url
      body = `<section class="pagehead"><div class="wrap"><nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a> › <span>${esc(cp.title)}</span></nav><h1>${esc(cp.title)}</h1></div></section>
<section class="svc-sec" style="padding-top:24px"><div class="wrap article">${cp.image ? img(cp.image, 'hero-pic', 'eager', 1200) : ''}${articleBody(cp.body, true) || '<p class="muted">Nothing here yet.</p>'}</div></section>
<section class="cta-band alt"><div class="wrap"><h2>${esc(c.contact.title || `Get in touch with ${b.name}`)}</h2><div class="svc-btns">${b.phone ? `<a class="btn" href="${callHref}">📞 Call now</a>` : ''}<a class="btn ghost" href="/contact">Send an enquiry</a></div></div></section>`
      extraLd.push({
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: opts.canonical ? new URL('/', opts.canonical).href : undefined },
          { '@type': 'ListItem', position: 2, name: cp.title, item: opts.canonical || undefined },
        ],
      })
    } else body = `<section class="blogpage"><div class="wrap"><p class="muted">This page was deleted.</p></div></section>`
  } else if (page.kind === 'service') {
    // One service's page: the better text first (the website's own, unless the Content Map page's was found better), then
    // what the other one, the photos and the reviews add
    const it = page.index >= 0 ? c.services.items[page.index] : undefined
    const m = page.page
    const d = it?.details
    const name = svcLinks.find((l) => (it ? l.index === page.index : l.map?.slug === m?.slug))?.title || it?.title || m?.service || 'Service'
    const written = !!m?.sections.length
    const h1 = (written && m?.h1) || name
    const only = !!m?.only && !!m.sections.length
    const newer = only || (!!m?.sections.length && !!m.beats && m.beats === textKey(d))
    const intro = (newer && m?.intro) || d?.intro || m?.intro || it?.text || ''
    const link = svcLinks.find((l) => (it ? l.index === page.index : l.map?.slug === m?.slug))
    title = (written && m?.title) || `${name}${b.city ? ` in ${b.city}` : ''} | ${b.name}`
    description = (written && m?.meta) || intro.slice(0, 155)
    // Two texts about one service: a section on a subject the website's own text already covers is left out
    const own = (newer ? m?.sections : d?.sections) ?? []
    const topics = new Set(own.map((x) => topicOf(x.heading)).filter(Boolean))
    const sections = only ? own : [...own, ...((newer ? d?.sections : m?.sections) ?? []).filter((x) => !topics.has(topicOf(x.heading)) && !own.some((o) => o.heading.trim().toLowerCase() === x.heading.trim().toLowerCase()))]
    const key = (q: string) => q.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    const faqs = [...((!only && d?.faqs) || []), ...(m?.faqs ?? [])].filter((f, k, all) => all.findIndex((x) => key(x.q) === key(f.q)) === k)
    // Photos of this service first; without any, the site's other photos
    let photos: Img[]
    let ownPhotos = m?.own ?? 0
    if (only) photos = m?.photos ?? []
    else if (m?.photos.length) {
      photos = m.photos
      if (!ownPhotos && it?.image) {
        photos = [it.image, ...photos.filter((x) => x.url !== it.image!.url)]
        ownPhotos = 1
      }
    } else {
      photos = it ? [pic(it.image), pic(it.image), pic(it.image), pic(it.image)].filter((x): x is Img => !!x).filter((x, k, all) => all.findIndex((y) => y.url === x.url) === k) : []
    }
    const main = photos[0]
    ogImage = main?.url ?? ogImage
    const areas = m?.areas.length ? m.areas : c.areas.places.slice(0, 12)
    const about = m?.reviews ?? []
    const revs = newestFirst<{ author: string; photo?: string; date?: string; rating: number; text: string }>(about.length || only ? about : c.reviews.items).slice(0, about.length || only ? undefined : HOME_ROW)
    const others = svcLinks.filter((l) => l !== link)
    const ctaHref = m?.cta?.url && !/^https?:\/\/[^/]+\/?$/.test(m.cta.url) && !m.cta.url.includes(`/${m.slug}`) ? m.cta.url : '#contact'
    const row = (label: string, v: string) => (v ? `<li><b>${label}:</b> ${v}</li>` : '')
    const info = `${(m?.facts ?? []).map((f) => `<li>${esc(f)}</li>`).join('')}${row('Open', b.hours.map((h) => `${esc(h.day)} ${esc(h.time)}`).join(' · '))}${row('Phone', b.phone ? `<a href="${callHref}">${esc(b.phone)}</a>` : '')}${row('Address', esc(b.address))}`
    let odd = false
    const block = (inner: string) => {
      odd = !odd
      return `<section class="svc-sec${odd ? ' alt' : ''}"><div class="wrap">${inner}</div></section>`
    }
    const contactPart = () => {
      altToggle = odd
      odd = !odd
      return parts.contact()
    }
    body = `<section class="svc-hero"><div class="wrap">
<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a> › ${visible('services') ? '<a href="/services">Services</a> › ' : ''}<span>${esc(name)}</span></nav>
<div class="svc-grid"><div><h1>${esc(h1)}</h1>${intro ? `<p class="lead">${esc(intro)}</p>` : ''}
<div class="svc-btns">${b.phone ? `<a class="btn" href="${callHref}">📞 Call now</a>` : ''}<a class="btn ghost" href="${esc(ctaHref)}">${esc(m?.cta?.label || 'Send an enquiry')}</a></div></div>
${main ? `<div class="hero-img">${img(main, '', 'eager', 900)}</div>` : ''}</div></div></section>
${info ? block(`<div class="card facts"><h2>At a glance</h2><ul>${info}</ul></div>`) : ''}
${sections.length ? block(`<div class="article">${sections.map((x) => `<h2>${esc(x.heading)}</h2>${articleBody(x.body)}`).join('')}</div>`) : ''}
${photos.length > 1 ? block(`${head({ title: ownPhotos > 1 ? `${name} — photos` : 'Our photos' })}<div class="gal">${(ownPhotos > 1 ? photos.slice(1, Math.max(ownPhotos, 5)) : photos.slice(1, 5)).map((p) => img(p, '', 'lazy', 400)).join('')}</div>`) : ''}
${
  revs.length
    ? block(
        `${head({ title: about.length ? `What customers say about ${name}` : 'What our customers say' })}<div class="rv">${revs
          .map((r) => `<article class="card"><div class="who">${r.photo ? `<img class="av" src="${url(r.photo)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="av">${initial(r.author)}</span>`}<div><b>${esc(r.author)}</b>${r.date ? `<br><small>${esc(r.date)}</small>` : ''}</div></div><div class="st">${stars(r.rating)}</div><p>${esc(r.text)}</p><small>Google review</small></article>`)
          .join('')}</div>`,
      )
    : ''
}
${faqs.length ? block(`${head({ title: `${name} — questions` })}<div class="faq">${faqs.map((f) => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('')}</div>`) : ''}
${areas.length ? block(`${head({ title: `Where we offer ${name}` })}<ul class="chips">${areas.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`) : ''}
${contactPart()}
${others.length ? block(`${head({ title: 'Our other services' })}<ul class="chips svc-links">${others.map((o) => `<li><a href="${esc(o.href)}">${esc(o.title)}</a></li>`).join('')}</ul>`) : ''}`
    extraLd.push(
      {
        '@context': 'https://schema.org',
        '@type': 'Service',
        name,
        serviceType: name,
        description: description || intro,
        areaServed: areas.length ? areas : b.city || undefined,
        provider: { '@type': 'LocalBusiness', name: b.name, telephone: b.phone || undefined, address: b.address || undefined },
        url: opts.canonical || undefined,
      },
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: opts.canonical ? new URL('/', opts.canonical).href : undefined },
          ...(visible('services') ? [{ '@type': 'ListItem', position: 2, name: 'Services', item: opts.canonical ? new URL('/services', opts.canonical).href : undefined }] : []),
          { '@type': 'ListItem', position: visible('services') ? 3 : 2, name, item: opts.canonical || undefined },
        ],
      },
    )
    if (faqs.length) extraLd.push({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faqs.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) })
  } else if (page.kind === 'policy') {
    const list = policiesOf(c)
    title = `${POLICY_LABEL} | ${b.name}`
    description = list.length ? `${list.map((p) => p.title).join(', ')} of ${b.name}.`.slice(0, 155) : ''
    body = `<section class="pagehead"><div class="wrap"><nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a> › <span>${POLICY_LABEL}</span></nav><h1>${POLICY_LABEL}</h1>${
      list.length > 1 ? `<ul class="chips svc-links" style="margin-top:18px">${list.map((p, k) => `<li><a href="#policy-${k + 1}">${esc(p.title)}</a></li>`).join('')}</ul>` : ''
    }</div></section>
<section class="svc-sec" style="padding-top:24px"><div class="wrap article">${
      // Headings inside a policy are one level below the policy's name
      list.map((p, k) => `<h2 id="policy-${k + 1}" style="scroll-margin-top:96px">${esc(p.title)}</h2>${articleBody(p.body, true).replace(/<(\/?)h2>/g, '<$1h3>')}`).join('') || (ed ? '<p class="muted">No policies yet. Click “Add policies” above.</p>' : '')
    }</div></section>`
  } else if (page.kind === 'blog') {
    title = `Blog | ${b.name}`
    description = `Guides, tips and news from ${b.name}${b.city ? ` in ${b.city}` : ''}.`
    body = `<section class="blogpage"><div class="wrap">${head({ eyebrow: b.name, title: 'Blog' }).replace(/h2>/g, 'h1>')}${
      page.posts.length
        ? blogCards(page.posts)
        : '<p class="muted">No articles yet.</p>'
    }</div></section>`
  } else if (page.kind === 'post') {
    const p = page.post
    title = `${p.title} | ${b.name}`
    description = p.meta_description
    if (p.image_url) ogImage = p.image_url
    body = `<article class="blogpage"><div class="wrap article"><a class="back" href="/blog">← All articles</a><h1>${esc(p.title)}</h1><small class="muted">${esc(dayLabel(p.published_at))}</small>${
      p.image_url ? `<img class="hero-pic" src="${url(p.image_url)}" alt="${esc(p.title)}" decoding="async">` : ''
    }${articleBody(p.body)}<p style="margin-top:28px"><a class="btn" href="${callHref}">📞 ${esc(c.hero.ctaLabel || 'Call Now')}</a></p></div></article>`
    extraLd.push({
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: p.title,
      description: p.meta_description,
      image: p.image_url || undefined,
      datePublished: p.published_at,
      author: { '@type': 'Organization', name: b.name },
      publisher: { '@type': 'Organization', name: b.name },
      mainEntityOfPage: opts.canonical || undefined,
    })
  } else {
    title = `Page not found | ${b.name}`
    body = `<section class="blogpage"><div class="wrap" style="text-align:center">${head({ title: 'Page not found', subtitle: 'The page you are looking for is not here.' }).replace(/h2>/g, 'h1>')}<a class="btn" href="/">Go to the home page</a></div></section>`
  }

  const header = `<header class="hdr" data-section="header">${editBtn('header')}<div class="wrap"><a class="brand" href="${home ? '#hero' : '/'}">${b.logoUrl ? `<img src="${url(b.logoUrl)}" alt="${esc(b.name)} logo">` : ''}<b>${esc(b.name)}</b></a><nav class="nav">${nav}</nav>${b.phone ? `<a class="btn call" href="${callHref}">Call Now</a>` : ''}<button class="burger" type="button" aria-label="Menu">☰</button></div></header>`

  const socials = [
    ['Facebook', b.socials.facebook],
    ['Instagram', b.socials.instagram],
    ['YouTube', b.socials.youtube],
  ].filter(([, u]) => u)
  const policy = hasPolicies(c)
  const mapLinks = inFooter('svc-col') && svcLinks.some((l) => l.map) ? svcLinks : [] // every service, once
  const footer = `<footer data-section="footer">${editBtn('footer')}<div class="wrap"><div class="cols"><div>${b.logoUrl ? `<img src="${url(b.logoUrl)}" alt="" style="height:52px;width:auto;background:#fff;border-radius:10px;padding:3px;margin-bottom:14px">` : ''}<p style="font-family:var(--hf);font-size:1.2rem;margin-bottom:8px"><b>${esc(b.name)}</b></p><p>${esc(c.footer.about)}</p></div>
<div><b>Contact</b><ul style="margin-top:10px">${b.phone ? `<li><a href="tel:${tel(b.phone)}">${esc(b.phone)}</a></li>` : ''}${b.address ? `<li>${esc(b.address)}</li>` : ''}${socials.map(([n, u]) => `<li><a href="${url(u)}" target="_blank" rel="noopener">${n}</a></li>`).join('')}</ul></div>
${mapLinks.length ? `<div><b>Services</b><ul style="margin-top:10px">${mapLinks.map((l) => `<li><a href="${esc(l.href)}">${esc(l.title)}</a></li>`).join('')}</ul></div>` : ''}
<div><b>Quick links</b><ul style="margin-top:10px">${shown.filter((id) => id !== 'hero' && inFooter(id)).map((id) => `<li><a href="${to(id)}">${esc(SECTION_LABELS[id])}</a></li>`).join('')}${inFooter('svc-pages') ? svcLinks.filter((l) => !mapLinks.includes(l)).map((l) => `<li><a href="${esc(l.href)}">${esc(l.title)}</a></li>`).join('') : ''}${(c.customPages ?? []).filter((p) => inFooter(`page:${p.slug}`)).map((p) => `<li><a href="/${esc(p.slug)}">${esc(p.title)}</a></li>`).join('')}${opts.hasBlog && inFooter('blog') ? '<li><a href="/blog">Blog</a></li>' : ''}</ul></div></div>
<div class="copy">© ${new Date().getFullYear()} ${esc(b.name)}. All rights reserved.${policy && inFooter('policy') ? ` · <a href="/${POLICY_SLUG}">${POLICY_LABEL}</a>` : ''}</div></div></footer>`

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    name: b.name,
    description: c.seo.description,
    telephone: b.phone || undefined,
    email: b.email || undefined,
    image: c.hero.image?.url || undefined,
    logo: b.logoUrl || undefined,
    address: b.address ? { '@type': 'PostalAddress', streetAddress: b.address, addressLocality: b.city || undefined } : undefined,
    geo: b.lat != null && b.lng != null ? { '@type': 'GeoCoordinates', latitude: b.lat, longitude: b.lng } : undefined,
    hasMap: b.mapsUrl || undefined,
    aggregateRating: c.reviews.rating && c.reviews.count ? { '@type': 'AggregateRating', ratingValue: c.reviews.rating, reviewCount: c.reviews.count } : undefined,
    areaServed: c.areas.places.length ? c.areas.places : undefined,
    sameAs: socials.map(([, u]) => u).filter(Boolean),
  }
  const faqSchema = home && c.faqs.items.length && visible('faqs')
    ? { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: c.faqs.items.slice(0, 5).map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) } // the ones shown there
    : null
  // The first big photo starts downloading straight away (largest paint on phones)
  const firstPic = page.kind === 'home' ? (visible('hero') ? c.hero.image?.url : '') : page.kind === 'service' || page.kind === 'custom' ? ogImage : page.kind === 'post' ? page.post.image_url : ''
  const heroPreload = firstPic && RESIZE && /^https:\/\//i.test(firstPic) ? `<link rel="preload" as="image" imagesrcset="${[450, 900, 1800].map((x) => `${esc(sized(firstPic, x))} ${x}w`).join(', ')}" imagesizes="100vw">` : firstPic ? `<link rel="preload" as="image" href="${url(firstPic)}">` : ''
  const ld = (o: unknown) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(description)}">${opts.noindex || page.kind === 'notfound' ? '<meta name="robots" content="noindex,nofollow">' : ''}${opts.canonical ? `<link rel="canonical" href="${esc(opts.canonical)}">` : ''}
<meta property="og:type" content="${page.kind === 'post' ? 'article' : 'website'}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}">${ogImage ? `<meta property="og:image" content="${url(ogImage)}">` : ''}${opts.canonical ? `<meta property="og:url" content="${esc(opts.canonical)}">` : ''}<meta name="twitter:card" content="summary_large_image">
${b.logoUrl ? `<link rel="icon" href="${url(b.logoUrl)}">` : ''}<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>${
  ed
    ? `<link href="https://fonts.googleapis.com/css2?${t.fonts}&display=swap" rel="stylesheet">`
    : `<link rel="preload" as="style" href="https://fonts.googleapis.com/css2?${t.fonts}&display=swap"><link href="https://fonts.googleapis.com/css2?${t.fonts}&display=swap" rel="stylesheet" media="print" onload="this.media='all'"><noscript><link href="https://fonts.googleapis.com/css2?${t.fonts}&display=swap" rel="stylesheet"></noscript>`
}${heroPreload}
<style>${css(t, primary)}${BLOG_CSS}${ed ? EDIT_CSS : ''}</style>${ld(schema)}${faqSchema ? ld(faqSchema) : ''}${extraLd.map(ld).join('')}</head>
<body${ed ? " data-lo-edit" : ""}>${header}<main>${body}</main>${footer}${b.phone ? `<a class="btn callbar" href="${callHref}">📞 Call Now</a>` : ''}
<script>${SITE_JS}${ed ? EDIT_JS : ''}</script></body></html>`
  const crumb = (o: unknown) => (o as { '@type'?: string })['@type'] === 'BreadcrumbList'
  return { html, part: { title, description, css: `${css(t, primary)}${BLOG_CSS}`, html: body, fonts: `https://fonts.googleapis.com/css2?${t.fonts}&display=swap`, ld: extraLd.filter((o) => !crumb(o)) } }
}
