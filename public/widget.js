/* public/widget.js
 * Local Octo website widgets (FAQ, Reviews and Gallery). Embed:
 *   <div data-localocto="faq" data-key="BUSINESS_PUBLIC_KEY"></div>
 *   <script src="https://review.localocto.com/widget.js" data-api="https://<project>.supabase.co/functions/v1/widget-data" async></script>
 * Renders inside a Shadow DOM (the site's CSS can't break it). The FAQ widget also adds FAQPage schema to the page.
 * The app uses window.LocalOctoWidget.render(el, type, data) for its live preview.
 */
(function () {
  'use strict'
  if (window.LocalOctoWidget && window.LocalOctoWidget.version) return

  var DEFAULTS = {
    faq: { title: 'Frequently Asked Questions', showTitle: true, textColor: '#1c1530', backgroundColor: '#ffffff', accentColor: '#8235ec', borderRadius: 12, expandFirst: true },
    reviews: { title: 'What our customers say', showTitle: true, textColor: '#1c1530', backgroundColor: '#ffffff', accentColor: '#8235ec', borderRadius: 12, minRating: 4, count: 6, showButton: true },
    gallery: { title: 'Our photos', showTitle: true, textColor: '#1c1530', backgroundColor: '#ffffff', accentColor: '#8235ec', borderRadius: 12, columns: 3, count: 12 },
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }
  function merge(type, s) {
    var out = {}
    var d = DEFAULTS[type]
    for (var k in d) out[k] = s && s[k] !== undefined && s[k] !== null && s[k] !== '' ? s[k] : d[k]
    return out
  }
  function stars(n, color) {
    var h = ''
    for (var i = 1; i <= 5; i++) h += '<span style="color:' + (i <= Math.round(n) ? color : '#d6d3dd') + '">\u2605</span>'
    return h
  }
  function ago(iso) {
    var d = new Date(iso)
    if (isNaN(d)) return ''
    var days = Math.floor((Date.now() - d.getTime()) / 86400000)
    if (days < 1) return 'today'
    if (days < 30) return days + (days === 1 ? ' day ago' : ' days ago')
    var m = Math.floor(days / 30)
    if (m < 12) return m + (m === 1 ? ' month ago' : ' months ago')
    var y = Math.floor(m / 12)
    return y + (y === 1 ? ' year ago' : ' years ago')
  }

  function css(s) {
    var r = Number(s.borderRadius) || 0
    return (
      ':host{all:initial;display:block}' +
      '.w{font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:' + s.textColor + ';background:' + s.backgroundColor + ';border-radius:' + r + 'px;padding:20px;line-height:1.5;box-sizing:border-box}' +
      '.w *{box-sizing:border-box}' +
      'h2{margin:0 0 14px;font-size:22px;font-weight:700;line-height:1.25}' +
      'details{border:1px solid rgba(0,0,0,.1);border-radius:' + Math.max(0, r - 4) + 'px;margin:0 0 10px;background:rgba(255,255,255,.6)}' +
      'summary{cursor:pointer;list-style:none;padding:14px 44px 14px 16px;font-weight:600;font-size:16px;position:relative}' +
      'summary::-webkit-details-marker{display:none}' +
      'summary:after{content:"+";position:absolute;right:16px;top:50%;transform:translateY(-50%);font-size:22px;font-weight:400;color:' + s.accentColor + '}' +
      'details[open] summary:after{content:"\u2013"}' +
      '.a{padding:0 16px 14px;font-size:15px;opacity:.85;white-space:pre-line}' +
      '.top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin:0 0 14px}' +
      '.sum{display:flex;align-items:center;gap:8px;font-size:15px}.sum b{font-size:20px}' +
      '.btn{display:inline-block;background:' + s.accentColor + ';color:#fff;text-decoration:none;font-weight:600;font-size:14px;padding:9px 14px;border-radius:' + Math.max(4, r - 4) + 'px}' +
      '.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}' +
      '.c{border:1px solid rgba(0,0,0,.1);border-radius:' + Math.max(0, r - 4) + 'px;padding:14px;background:rgba(255,255,255,.6)}' +
      '.h{display:flex;align-items:center;gap:10px;margin:0 0 6px}' +
      '.av{width:36px;height:36px;border-radius:50%;display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;flex-shrink:0;overflow:hidden}' +
      '.av img{width:100%;height:100%;object-fit:cover}' +
      '.n{font-weight:600;font-size:15px}.d{font-size:12px;opacity:.65}' +
      '.st{font-size:16px;letter-spacing:1px}' +
      '.t{font-size:14px;margin:6px 0 0;display:-webkit-box;-webkit-line-clamp:6;-webkit-box-orient:vertical;overflow:hidden}' +
      '.f{margin:12px 0 0;font-size:11px;opacity:.55;text-align:right}' +
      '.e{font-size:14px;opacity:.7}' +
      '.pg{display:grid;grid-template-columns:repeat(' + (Math.min(6, Math.max(1, Number(s.columns) || 3))) + ',minmax(0,1fr));gap:8px}' +
      '@media (max-width:560px){.pg{grid-template-columns:repeat(2,minmax(0,1fr))}}' +
      '.pg a{display:block;overflow:hidden;border-radius:' + Math.max(0, r - 4) + 'px;background:rgba(0,0,0,.05)}' +
      '.pg img{display:block;width:100%;aspect-ratio:1/1;object-fit:cover;transition:transform .25s}' +
      '.pg a:hover img{transform:scale(1.04)}'
    )
  }

  function faqSchema(key, items) {
    try {
      var id = 'localocto-faq-schema-' + key
      var old = document.getElementById(id)
      if (old) old.remove()
      if (!items.length) return
      var el = document.createElement('script')
      el.type = 'application/ld+json'
      el.id = id
      el.textContent = JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: items.map(function (f) {
          return { '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } }
        }),
      })
      document.head.appendChild(el)
    } catch (e) {
      /* ignore */
    }
  }

  function render(el, type, data, opts) {
    type = type === 'reviews' || type === 'gallery' ? type : 'faq'
    data = data || {}
    var s = merge(type, data.settings)
    var items = data.items || []
    var root = el.shadowRoot || el.attachShadow({ mode: 'open' })
    var html = '<style>' + css(s) + '</style><div class="w">'

    if (type === 'faq') {
      if (s.showTitle) html += '<h2>' + esc(s.title) + '</h2>'
      if (!items.length) html += '<p class="e">No questions yet.</p>'
      items.forEach(function (f, i) {
        html += '<details' + (s.expandFirst && i === 0 ? ' open' : '') + '><summary>' + esc(f.question) + '</summary><div class="a">' + esc(f.answer) + '</div></details>'
      })
      if (opts && opts.key) faqSchema(opts.key, items)
    } else if (type === 'gallery') {
      if (s.showTitle) html += '<h2>' + esc(s.title) + '</h2>'
      if (!items.length) html += '<p class="e">No photos yet.</p>'
      html += '<div class="pg">'
      items.slice(0, Math.min(48, Math.max(1, Number(s.count) || 12))).forEach(function (p) {
        html += '<a href="' + esc(p.url) + '" target="_blank" rel="noopener"><img src="' + esc(p.url) + '" alt="' + esc((data.business && data.business.name) || '') + '" loading="lazy"></a>'
      })
      html += '</div>'
    } else {
      var b = data.business || {}
      html += '<div class="top">'
      html += '<div>' + (s.showTitle ? '<h2 style="margin:0 0 4px">' + esc(s.title) + '</h2>' : '')
      if (b.rating) html += '<div class="sum"><b>' + Number(b.rating).toFixed(1) + '</b><span class="st">' + stars(b.rating, '#f5a623') + '</span><span>' + (b.reviewCount ? esc(b.reviewCount) + ' reviews on Google' : 'on Google') + '</span></div>'
      html += '</div>'
      if (s.showButton && b.reviewUrl) html += '<a class="btn" href="' + esc(b.reviewUrl) + '" target="_blank" rel="noopener">Write a review</a>'
      html += '</div>'
      if (!items.length) html += '<p class="e">No reviews to show yet.</p>'
      html += '<div class="g">'
      items.forEach(function (r) {
        var name = r.author || 'Customer'
        var av = r.author_photo_url
          ? '<div class="av"><img src="' + esc(r.author_photo_url) + '" alt="" referrerpolicy="no-referrer" loading="lazy"></div>'
          : '<div class="av" style="background:' + esc(r.avatar_color || s.accentColor) + '">' + esc(name.charAt(0).toUpperCase()) + '</div>'
        html +=
          '<div class="c"><div class="h">' + av + '<div><div class="n">' + esc(name) + '</div><div class="d">' + esc(ago(r.review_created_at)) + '</div></div></div>' +
          '<div class="st">' + stars(r.rating, '#f5a623') + '</div><p class="t">' + esc(r.text) + '</p></div>'
      })
      html += '</div><p class="f">Google reviews</p>'
    }
    root.innerHTML = html + '</div>'
  }

  var script = document.currentScript
  var api = (script && script.getAttribute('data-api')) || ''

  function load(el) {
    if (el.getAttribute('data-localocto-done')) return
    el.setAttribute('data-localocto-done', '1')
    var type = el.getAttribute('data-localocto')
    var key = el.getAttribute('data-key')
    if (!api || !key) return
    fetch(api + '?k=' + encodeURIComponent(key) + '&w=' + encodeURIComponent(type))
      .then(function (r) {
        return r.ok ? r.json() : null
      })
      .then(function (d) {
        if (d) render(el, type, d, { key: key })
      })
      .catch(function () {})
  }
  function init() {
    var els = document.querySelectorAll('[data-localocto]')
    for (var i = 0; i < els.length; i++) load(els[i])
  }

  window.LocalOctoWidget = { version: 1, render: render, defaults: DEFAULTS, init: init }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init)
  else init()
})()
