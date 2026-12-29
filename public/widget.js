/* public/widget.js
 * Local Octo website widgets (FAQ, Reviews, Gallery and Blog). Embed:
 *   <div data-localocto="faq" data-key="BUSINESS_PUBLIC_KEY"></div>
 *   <script src="https://review.localocto.com/widget.js" data-api="https://<project>.supabase.co/functions/v1/widget-data" async></script>
 * Renders inside a Shadow DOM (the site's CSS can't break it). The FAQ widget also adds FAQPage schema to the page.
 * Blog: put it on its own page (e.g. /blog). It lists the articles; each opens on the same page at ?post=<slug>
 * (its own link, page title, meta description and BlogPosting schema), with a link back to the list.
 * Page codes: <div data-localocto="page" data-page="about" data-key="…"></div> shows one whole page (About, Services, a
 * service, Service areas, Contact, Privacy policy …) of the business's website content; the contact form works there too.
 * Speed plugins (WP Rocket, LiteSpeed …) and page builders may run this file without its <script> tag, and React sites add
 * the <div> later: the address is then taken from any script tag with data-api (else API below), and new places are watched.
 * data-demo: a demo inside the app (not counted as connected, the form sends nothing).
 * The app uses window.LocalOctoWidget.render(el, type, data) for its live preview.
 */
(function () {
  'use strict'
  // Loaded already (several codes on one page, or a page builder added this one later): only fill the new places
  if (window.LocalOctoWidget && window.LocalOctoWidget.version) {
    window.LocalOctoWidget.init()
    return
  }

  var DEFAULTS = {
    faq: { title: 'Frequently Asked Questions', showTitle: true, textColor: '#1c1530', backgroundColor: '#ffffff', accentColor: '#8235ec', borderRadius: 12, expandFirst: true },
    reviews: { title: 'What our customers say', showTitle: true, textColor: '#1c1530', backgroundColor: '#ffffff', accentColor: '#8235ec', borderRadius: 12, minRating: 4, count: 6, showButton: true },
    gallery: { title: 'Our photos', showTitle: true, textColor: '#1c1530', backgroundColor: '#ffffff', accentColor: '#8235ec', borderRadius: 12, columns: 3, count: 12 },
    blog: { title: 'Blog', showTitle: true, textColor: '#1c1530', backgroundColor: '#ffffff', accentColor: '#8235ec', borderRadius: 12, count: 12, showImages: true },
  }
  var TYPES = ['faq', 'reviews', 'gallery', 'blog', 'page']

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }
  // No markdown marks in questions and answers
  function plain(s) {
    return String(s == null ? '' : s).replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#{1,6}\s+/gm, '').trim()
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
      '.pg a:hover img{transform:scale(1.04)}' +
      '.bl{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px}' +
      '.bc{display:flex;flex-direction:column;border:1px solid rgba(0,0,0,.1);border-radius:' + Math.max(0, r - 4) + 'px;overflow:hidden;background:rgba(255,255,255,.6);text-decoration:none;color:inherit}' +
      '.bc img{display:block;width:100%;aspect-ratio:16/9;object-fit:cover}' +
      '.bc .in{padding:14px 16px 16px;display:flex;flex-direction:column;gap:6px;flex:1}' +
      '.bc h3{margin:0;font-size:18px;line-height:1.3;font-weight:700}' +
      '.bc p{margin:0;font-size:15px;opacity:.85}' +
      '.more{margin-top:auto;padding-top:6px;font-weight:600;font-size:15px;color:' + s.accentColor + '}' +
      '.ar{max-width:760px;margin:0 auto}' +
      '.ar h1{margin:6px 0 6px;font-size:30px;line-height:1.2;font-weight:800}' +
      '.ar .hero{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:' + Math.max(0, r - 4) + 'px;margin:14px 0 18px}' +
      '.ar h2{margin:26px 0 8px;font-size:22px}' +
      '.ar p,.ar li{font-size:17px;line-height:1.7}' +
      '.ar p{margin:0 0 14px}.ar ul,.ar ol{margin:0 0 14px;padding-left:22px}' +
      '.back{display:inline-block;font-weight:600;font-size:15px;color:' + s.accentColor + ';text-decoration:none}'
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

  function day(iso) {
    var d = new Date(iso)
    return isNaN(d) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
  }
  // Article body: paragraphs (blank line), "## " subheadings, "- " bullets, "1. " numbered points. Everything is escaped.
  function body(text) {
    var out = ''
    String(text || '').split(/\n{2,}/).forEach(function (block) {
      var lines = block.split('\n').filter(function (l) { return l.trim() })
      if (!lines.length) return
      var para = []
      var list = []
      var tag = 'ul'
      var from = 1
      function flush() {
        if (para.length) out += '<p>' + esc(para.join(' ')) + '</p>'
        if (list.length) out += '<' + tag + (tag === 'ol' && from > 1 ? ' start="' + from + '"' : '') + '>' + list.map(function (l) { return '<li>' + esc(l) + '</li>' }).join('') + '</' + tag + '>'
        para = []
        list = []
      }
      lines.forEach(function (l) {
        var t = l.trim()
        if (/^#{1,6}\s+/.test(t)) { flush(); out += '<h2>' + esc(t.replace(/^#{1,6}\s+/, '')) + '</h2>' }
        else if (/^([-*•]|\d{1,3}[.)])\s+/.test(t)) {
          var kind = /^\d/.test(t) ? 'ol' : 'ul'
          if (para.length || (list.length && kind !== tag)) flush()
          if (!list.length) from = parseInt(t, 10) || 1
          tag = kind
          list.push(t.replace(/^([-*•]|\d{1,3}[.)])\s+/, ''))
        }
        else { if (list.length) flush(); para.push(t) }
      })
      flush()
    })
    return out
  }
  function postLink(slug) {
    try {
      var u = new URL(window.location.href)
      if (slug) u.searchParams.set('post', slug)
      else u.searchParams.delete('post')
      u.hash = ''
      return u.pathname + u.search
    } catch (e) {
      return '?post=' + encodeURIComponent(slug || '')
    }
  }
  // Page title, meta description, canonical link and BlogPosting schema for an open article
  function articleHead(key, post, business) {
    try {
      document.title = post.title + (business && business.name ? ' | ' + business.name : '')
      var meta = document.querySelector('meta[name="description"]')
      if (!meta) {
        meta = document.createElement('meta')
        meta.name = 'description'
        document.head.appendChild(meta)
      }
      meta.content = post.meta_description || ''
      var canon = document.querySelector('link[rel="canonical"]')
      if (!canon) {
        canon = document.createElement('link')
        canon.rel = 'canonical'
        document.head.appendChild(canon)
      }
      canon.href = window.location.origin + postLink(post.slug)
      var id = 'localocto-blog-schema-' + key
      var old = document.getElementById(id)
      if (old) old.remove()
      var el = document.createElement('script')
      el.type = 'application/ld+json'
      el.id = id
      el.textContent = JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        headline: post.title,
        description: post.meta_description || '',
        image: post.image_url || undefined,
        datePublished: post.published_at,
        author: { '@type': 'Organization', name: (business && business.name) || '' },
        publisher: { '@type': 'Organization', name: (business && business.name) || '' },
        mainEntityOfPage: canon.href,
      })
      document.head.appendChild(el)
    } catch (e) {
      /* ignore */
    }
  }

  // One whole page (page codes): made by the server, shown in the Shadow DOM
  function renderPage(el, part, opts) {
    var root = el.shadowRoot || el.attachShadow({ mode: 'open' })
    if (part.fonts && !document.querySelector('link[href="' + part.fonts.replace(/"/g, '') + '"]')) {
      var l = document.createElement('link')
      l.rel = 'stylesheet'
      l.href = part.fonts
      document.head.appendChild(l)
    }
    root.innerHTML = '<style>' + part.css + '</style><div class="lo-page">' + part.html + '</div>'
    root.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a')
      var h = a && a.getAttribute('href')
      if (h && h.charAt(0) === '#') {
        e.preventDefault()
        var t = h.length > 1 && root.getElementById(h.slice(1))
        if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' })
      } else if (a && opts.demo) e.preventDefault()
    })
    root.querySelectorAll('.map-tap').forEach(function (b) {
      b.addEventListener('click', function () {
        var f = document.createElement('iframe')
        f.src = b.getAttribute('data-map')
        f.title = 'Map'
        f.loading = 'lazy'
        b.replaceWith(f)
      })
    })
    root.querySelectorAll('.pager').forEach(function (p) {
      var g = p.previousElementSibling
      p.addEventListener('click', function (e) {
        var b = e.target.closest('button')
        if (!b) return
        g.querySelectorAll('[data-page]').forEach(function (x) { x.hidden = x.getAttribute('data-page') !== b.getAttribute('data-go') })
        p.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b) })
      })
    })
    root.querySelectorAll('form[data-lo-form]').forEach(function (f) {
      f.addEventListener('submit', function (e) {
        e.preventDefault()
        var m = f.querySelector('.form-msg')
        var b = f.querySelector('button[type=submit]')
        if (opts.demo) { m.textContent = 'This is a demo: nothing was sent.'; return }
        var d = { action: 'enquiry', key: opts.key }
        new FormData(f).forEach(function (v, k) { d[k] = String(v) })
        d.page = window.location.hostname + window.location.pathname
        b.disabled = true
        m.textContent = 'Sending\u2026'
        fetch(api.replace(/widget-data\/?$/, 'hosting'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(d) })
          .then(function (r) { return r.json() })
          .then(function (r) {
            if (r && r.ok) { f.reset(); m.textContent = 'Thank you! We will get back to you soon.' }
            else m.textContent = (r && r.error) || 'Could not send. Please call us instead.'
          })
          .catch(function () { m.textContent = 'Could not send. Please call us instead.' })
          .then(function () { b.disabled = false })
      })
    })
    if (opts.demo) return
    try {
      ;(part.ld || []).forEach(function (o) {
        var s = document.createElement('script')
        s.type = 'application/ld+json'
        s.textContent = JSON.stringify(o)
        document.head.appendChild(s)
      })
      if (part.description && !document.querySelector('meta[name="description"]')) {
        var meta = document.createElement('meta')
        meta.name = 'description'
        meta.content = part.description
        document.head.appendChild(meta)
      }
    } catch (e) {
      /* ignore */
    }
  }

  // Themes hide empty blocks (Shopify: div:empty { display: none }), and the widget's content is in its Shadow DOM
  function render(el, type, data, opts) {
    el.style.setProperty('display', 'block', 'important')
    type = TYPES.indexOf(type) >= 0 ? type : 'faq'
    data = data || {}
    if (type === 'page') {
      if (data.part) renderPage(el, data.part, opts || {})
      return
    }
    var s = merge(type, data.settings)
    var items = data.items || []
    if (type === 'faq') items = items.map(function (f) { return { question: plain(f.question), answer: plain(f.answer) } })
    var root = el.shadowRoot || el.attachShadow({ mode: 'open' })
    var html = '<style>' + css(s) + '</style><div class="w">'

    if (type === 'faq') {
      if (s.showTitle) html += '<h2>' + esc(s.title) + '</h2>'
      if (!items.length) html += '<p class="e">No questions yet.</p>'
      items.forEach(function (f, i) {
        html += '<details' + (s.expandFirst && i === 0 ? ' open' : '') + '><summary>' + esc(f.question) + '</summary><div class="a">' + esc(f.answer) + '</div></details>'
      })
      if (opts && opts.key) faqSchema(opts.key, items)
    } else if (type === 'blog' && data.post) {
      var post = data.post
      var listHref = opts && opts.link ? opts.link('') : postLink('')
      html += '<article class="ar"><a class="back" href="' + esc(listHref) + '">\u2190 All articles</a>'
      html += '<h1>' + esc(post.title) + '</h1><div class="d">' + esc(day(post.published_at)) + '</div>'
      if (s.showImages && post.image_url) html += '<img class="hero" src="' + esc(post.image_url) + '" alt="' + esc(post.title) + '" onerror="this.remove()">'
      html += body(post.body) + '</article>'
      if (opts && opts.key) articleHead(opts.key, post, data.business)
    } else if (type === 'blog') {
      if (s.showTitle) html += '<h2>' + esc(s.title) + '</h2>'
      if (!items.length) html += '<p class="e">No articles yet.</p>'
      html += '<div class="bl">'
      items.forEach(function (p) {
        var href = opts && opts.link ? opts.link(p.slug) : postLink(p.slug)
        html += '<a class="bc" href="' + esc(href) + '">'
        if (s.showImages && p.image_url) html += '<img src="' + esc(p.image_url) + '" alt="' + esc(p.title) + '" loading="lazy" onerror="this.remove()">'
        html += '<div class="in"><div class="d">' + esc(day(p.published_at)) + '</div><h3>' + esc(p.title) + '</h3><p>' + esc(p.excerpt) + '</p><span class="more">Read more \u2192</span></div></a>'
      })
      html += '</div>'
    } else if (type === 'gallery') {
      if (s.showTitle) html += '<h2>' + esc(s.title) + '</h2>'
      if (!items.length) html += '<p class="e">No photos yet.</p>'
      html += '<div class="pg">'
      items.slice(0, Math.min(48, Math.max(1, Number(s.count) || 12))).forEach(function (p) {
        html += '<a href="' + esc(p.url) + '" target="_blank" rel="noopener"><img src="' + esc(p.url) + '" alt="' + esc(p.alt || (data.business && data.business.name) || '') + '" loading="lazy"></a>'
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
      if (!items.length && !(opts && opts.key)) html += '<p class="e">No reviews to show yet.</p>'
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
    if (opts && opts.onOpen) {
      root.querySelectorAll('a.bc, a.back').forEach(function (a, i) {
        a.addEventListener('click', function (e) {
          e.preventDefault()
          opts.onOpen(a.classList.contains('back') ? '' : items[i] && items[i].slug)
        })
      })
    }
  }

  var API = 'https://cdvtkvfpcjgmujbswgei.supabase.co/functions/v1/widget-data'
  var script = document.currentScript
  var tag = script && script.getAttribute('data-api') ? script : document.querySelector('script[data-api*="/widget-data"]')
  var api = (tag && tag.getAttribute('data-api')) || API

  function load(el) {
    if (el.getAttribute('data-localocto-done')) return
    el.setAttribute('data-localocto-done', '1')
    var type = el.getAttribute('data-localocto')
    var key = el.getAttribute('data-key')
    if (!api || !key) return
    var demo = el.hasAttribute('data-demo')
    var slug = type === 'page' ? el.getAttribute('data-page') || '' : ''
    if (type === 'blog' && !demo) {
      try {
        slug = (new URL(window.location.href).searchParams.get('post') || '').toLowerCase()
      } catch (e) {
        slug = ''
      }
    }
    // The page the widget is on (inside a frame, e.g. Wix: the page that holds the frame), so the app can show it as connected
    var page = ''
    if (!demo) try {
      var at = new URL(window.top === window.self ? window.location.href : document.referrer || window.location.href)
      page = at.origin + at.pathname
    } catch (e) {
      page = ''
    }
    var url = api + '?k=' + encodeURIComponent(key) + '&w=' + encodeURIComponent(type) + (slug ? '&p=' + encodeURIComponent(slug) : '') + (page ? '&u=' + encodeURIComponent(page) : '') + (demo ? '&t=' + Date.now() : '')
    var get = function (again) {
      return fetch(url).catch(function (e) {
        if (!again) throw e
        return new Promise(function (ok) { setTimeout(ok, 3000) }).then(function () { return get(false) })
      })
    }
    get(true)
      .then(function (r) {
        return r.ok || slug ? r.json() : null
      })
      .then(function (d) {
        if (!d) return
        if (type === 'page') return d.part && render(el, type, d, { key: key, demo: demo })
        // Nothing to show yet: a client's website stays clean instead of saying so
        var none = !demo && !(d.items || []).length && !d.post
        if (none && (type === 'faq' || type === 'gallery' || (type === 'reviews' && !(d.business && d.business.rating)))) return
        // Unknown article: show the list instead
        if (slug && !d.post) {
          el.removeAttribute('data-localocto-done')
          try {
            history.replaceState(null, '', postLink(''))
          } catch (e) {
            /* ignore */
          }
          return load(el)
        }
        render(el, type, d, demo ? { link: function () { return '#' } } : { key: key })
        if (slug) el.scrollIntoView && window.scrollY > el.offsetTop && el.scrollIntoView()
      })
      .catch(function () {})
  }
  function init() {
    var els = document.querySelectorAll('[data-localocto]:not([data-localocto-done])')
    for (var i = 0; i < els.length; i++) load(els[i])
  }
  // Places added after the page loaded (React, popups, page builders)
  function watch() {
    init()
    if (!window.MutationObserver || !document.body) return
    var wait = 0
    new MutationObserver(function () {
      if (!wait) wait = setTimeout(function () { wait = 0; init() }, 200)
    }).observe(document.body, { childList: true, subtree: true })
  }

  window.LocalOctoWidget = { version: 2, render: render, defaults: DEFAULTS, init: init }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch)
  else watch()
})()
