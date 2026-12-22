<?php
// integrations/html/localocto.php
/*
 * Local Octo — website connection for HTML sites (any hosting with PHP: Hostinger, cPanel…).
 * Upload this one file to the website's main folder (next to index.html) and open it once in the browser:
 *   https://yourdomain.com/localocto.php?key=YOUR_KEY   (the key is already filled in below when downloaded from Local Octo)
 * From then on Local Octo calls it every hour while updates are on, and it:
 *   - makes each blog article a page of its own, from one of your pages as the template: /blog/article-name/
 *   - keeps a blog list page at /blog/
 *   - fills the FAQ, Google reviews and gallery sections into your pages where you put these markers (once):
 *       <!-- localocto:faq -->   <!-- localocto:reviews -->   <!-- localocto:gallery -->   <!-- localocto:blog -->
 * Stopping or disconnecting in Local Octo never deletes anything here.
 */

// ---- Settings ----
const LOCALOCTO_KEY = '__LOCALOCTO_KEY__';
const LOCALOCTO_API = 'https://cdvtkvfpcjgmujbswgei.supabase.co/functions/v1/site-sync';
// The page whose design the articles use (its header, footer and styles); its <main> (or id="localocto-content") is replaced
const LOCALOCTO_TEMPLATE = 'index.html';
// Folder for the articles
const LOCALOCTO_BLOG_DIR = 'blog';
const LOCALOCTO_VERSION = '1.0.0';

// ------------------------------------------------------------------------------------------------

@set_time_limit(120);
header('X-Robots-Tag: noindex');
$root = __DIR__;
$isPost = ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST';
$body = $isPost ? json_decode((string) file_get_contents('php://input'), true) : null;
$given = $isPost ? (string) ($body['key'] ?? '') : (string) ($_GET['key'] ?? '');

if (!preg_match('/^[a-f0-9]{40}$/', LOCALOCTO_KEY)) lo_out(500, 'This file has no connection key. Download it again from Local Octo.', $isPost);
if ($given === '') lo_out(200, 'Local Octo connector is installed.', $isPost);
if (!hash_equals(LOCALOCTO_KEY, $given)) lo_out(403, 'Wrong key.', $isPost);

$report = lo_sync($root);
if ($isPost) {
    header('Content-Type: application/json');
    echo json_encode($report);
} else {
    header('Content-Type: text/html; charset=utf-8');
    $ok = empty($report['error']);
    echo '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local Octo</title><div style="font:16px/1.6 system-ui,sans-serif;max-width:640px;margin:60px auto;padding:0 20px">';
    echo '<h1 style="font-size:24px;color:' . ($ok ? '#0a7a3d' : '#b42318') . '">' . ($ok ? (empty($report['paused']) ? 'Connected to Local Octo' : 'Updates are stopped in Local Octo') : 'Sync failed') . '</h1>';
    if (!$ok) echo '<p>' . htmlspecialchars($report['error']) . '</p>';
    if ($ok && empty($report['paused'])) echo '<p>' . (int) $report['total'] . ' articles (' . (int) $report['created'] . ' new, ' . (int) $report['updated'] . ' updated, ' . (int) $report['removed'] . ' removed). Sections filled: ' . htmlspecialchars(implode(', ', $report['sections']) ?: 'none (add the markers to your pages)') . '.</p><p>Local Octo will keep the website up to date every hour. You can close this page.</p>';
    echo '</div>';
}
exit;

function lo_out($code, $msg, $json) {
    http_response_code($code);
    if ($json) {
        header('Content-Type: application/json');
        echo json_encode($code === 200 ? array('ok' => true, 'message' => $msg) : array('error' => $msg));
    } else {
        header('Content-Type: text/plain; charset=utf-8');
        echo $msg;
    }
    exit;
}

function lo_h($s) {
    return htmlspecialchars((string) $s, ENT_QUOTES, 'UTF-8');
}

/** Where this file lives on the site: "/" or "/subfolder/" */
function lo_base_path() {
    $dir = str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'] ?? '/'));
    return rtrim($dir, '/') . '/';
}
function lo_origin() {
    $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
    return ($https ? 'https' : 'http') . '://' . ($_SERVER['HTTP_HOST'] ?? 'localhost');
}

function lo_sync($root) {
    $last = @json_decode((string) @file_get_contents($root . '/.localocto-last.json'), true) ?: new stdClass();
    $base = lo_base_path();
    $payload = json_encode(array(
        'key' => LOCALOCTO_KEY,
        'kind' => 'html',
        'siteUrl' => lo_origin() . $base,
        'endpoint' => lo_origin() . ($_SERVER['SCRIPT_NAME'] ?? '/localocto.php'),
        'version' => LOCALOCTO_VERSION,
        'report' => $last,
        'blogBase' => $base . LOCALOCTO_BLOG_DIR,
    ));
    $res = lo_post(LOCALOCTO_API, $payload);
    if ($res['code'] === 401) return lo_save($root, array('error' => 'Not connected to Local Octo (disconnected in the app, or the business was removed). The website stays as it is.'));
    if ($res['code'] !== 200 || !is_array($res['data'])) return lo_save($root, array('error' => 'Local Octo answered ' . $res['code'] . ($res['err'] ? ' (' . $res['err'] . ')' : '')));
    $d = $res['data'];
    if (!empty($d['paused'])) return lo_save($root, array('paused' => true));

    $tplFile = $root . '/' . LOCALOCTO_TEMPLATE;
    if (!is_file($tplFile)) return lo_save($root, array('error' => 'The template page ' . LOCALOCTO_TEMPLATE . ' was not found next to localocto.php.'));
    $tpl = (string) file_get_contents($tplFile);
    // The template's design only (not the Local Octo sections filled into it), so unchanged articles aren't rewritten
    $tplHash = md5(preg_replace('/<!-- localocto:(\w+) -->.*?<!-- \/localocto:\1 -->/s', '', $tpl));
    $name = (string) ($d['business']['name'] ?? '');
    $blogDir = $root . '/' . LOCALOCTO_BLOG_DIR;
    if (!is_dir($blogDir) && !@mkdir($blogDir, 0755, true)) return lo_save($root, array('error' => 'Could not create the ' . LOCALOCTO_BLOG_DIR . ' folder (check the folder permissions).'));

    $created = 0; $updated = 0; $removed = 0; $keep = array();
    $posts = is_array($d['posts'] ?? null) ? $d['posts'] : array();
    $state = @json_decode((string) @file_get_contents($blogDir . '/.localocto.json'), true) ?: array();
    foreach ($posts as $p) {
        $slug = preg_replace('/[^a-z0-9-]/', '', strtolower((string) ($p['slug'] ?? '')));
        if ($slug === '' || empty($p['title'])) continue;
        $keep[] = $slug;
        $dir = $blogDir . '/' . $slug;
        $file = $dir . '/index.html';
        $hash = (string) ($p['hash'] ?? '') . '|' . $tplHash;
        if (is_file($file) && ($state[$slug] ?? '') === $hash) continue;
        $isNew = !is_file($file);
        if (!is_dir($dir)) @mkdir($dir, 0755, true);
        $url = lo_origin() . $base . LOCALOCTO_BLOG_DIR . '/' . $slug . '/';
        $date = !empty($p['publishedAt']) ? date('j F Y', strtotime($p['publishedAt'])) : '';
        $ld = array('@context' => 'https://schema.org', '@type' => 'BlogPosting', 'headline' => $p['title'], 'description' => $p['description'] ?? '', 'datePublished' => $p['publishedAt'] ?? '', 'mainEntityOfPage' => $url, 'author' => array('@type' => 'Organization', 'name' => $name));
        if (!empty($p['image'])) $ld['image'] = $p['image'];
        $article = '<style data-localocto>.lo-article{max-width:780px;margin:40px auto;padding:0 20px}.lo-article img.lo-cover{width:100%;border-radius:14px;margin:16px 0 22px;aspect-ratio:16/9;object-fit:cover}.lo-article .lo-date{opacity:.7;margin:.3em 0 0}.lo-article h2{margin:1.4em 0 .5em}</style>'
            . '<article class="lo-article"><p><a href="' . lo_h($base . LOCALOCTO_BLOG_DIR . '/') . '">← All articles</a></p><h1>' . lo_h($p['title']) . '</h1>'
            . ($date ? '<p class="lo-date">' . lo_h($date) . '</p>' : '')
            . (!empty($p['image']) ? '<img class="lo-cover" src="' . lo_h($p['image']) . '" alt="' . lo_h($p['imageAlt'] ?? $p['title']) . '">' : '')
            . (string) ($p['html'] ?? '')
            . '</article><script type="application/ld+json">' . str_replace('<', '\u003c', json_encode($ld, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)) . '</script>';
        $page = lo_page($tpl, $article, $p['title'] . ($name ? ' | ' . $name : ''), (string) ($p['description'] ?? ''), $url, (string) ($p['image'] ?? ''), $base);
        if (@file_put_contents($file, $page) === false) return lo_save($root, array('error' => 'Could not write ' . LOCALOCTO_BLOG_DIR . '/' . $slug . '/index.html (check the folder permissions).'));
        $state[$slug] = $hash;
        $isNew ? $created++ : $updated++;
    }
    // Articles deleted in Local Octo: their pages are removed (only pages this file made)
    foreach (array_keys($state) as $slug) {
        if (in_array($slug, $keep, true)) continue;
        @unlink($blogDir . '/' . $slug . '/index.html');
        @rmdir($blogDir . '/' . $slug);
        unset($state[$slug]);
        $removed++;
    }
    @file_put_contents($blogDir . '/.localocto.json', json_encode($state));

    // Blog list page
    $sections = is_array($d['sections'] ?? null) ? $d['sections'] : array();
    $list = '<div class="lo-article" style="max-width:1100px"><h1>Blog</h1>' . ((string) ($sections['blog'] ?? '') ?: '<p>No articles yet.</p>') . '</div>';
    @file_put_contents($blogDir . '/index.html', lo_page($tpl, $list, 'Blog' . ($name ? ' | ' . $name : ''), 'Articles from ' . $name, lo_origin() . $base . LOCALOCTO_BLOG_DIR . '/', '', $base));

    // Sections in the site's pages, between the markers
    $filled = array();
    foreach (lo_pages($root) as $f) {
        $html = (string) file_get_contents($f);
        $new = $html;
        foreach (array('faq', 'reviews', 'gallery', 'blog') as $w) {
            $content = (string) ($sections[$w] ?? '');
            $open = '<!-- localocto:' . $w . ' -->';
            $close = '<!-- /localocto:' . $w . ' -->';
            if (strpos($new, $open) === false) continue;
            // First time only the opening marker is there: the closing one is added after it
            if (strpos($new, $close) === false) $new = str_replace($open, $open . $close, $new);
            $new = preg_replace('/' . preg_quote($open, '/') . '.*?' . preg_quote($close, '/') . '/s', str_replace(array('\\', '$'), array('\\\\', '\\$'), $open . $content . $close), $new);
            $filled[$w] = true;
        }
        if ($new !== $html) @file_put_contents($f, $new);
    }

    return lo_save($root, array('created' => $created, 'updated' => $updated, 'removed' => $removed, 'total' => count($keep), 'sections' => array_keys($filled)));
}

/** The .html pages of the site (main folder and one level down), not the article pages */
function lo_pages($root) {
    $out = glob($root . '/*.html') ?: array();
    foreach (glob($root . '/*', GLOB_ONLYDIR) ?: array() as $d) {
        if (basename($d) === LOCALOCTO_BLOG_DIR) continue;
        $out = array_merge($out, glob($d . '/*.html') ?: array());
    }
    return $out;
}

/** An article (or the blog list) inside the template page: its <main> / id="localocto-content" replaced, title and SEO tags set */
function lo_page($tpl, $inner, $title, $desc, $url, $image, $base) {
    $html = $tpl;
    // Remove the template's own markers' sections
    $html = preg_replace('/<!-- localocto:(\w+) -->.*?<!-- \/localocto:\1 -->/s', '', $html);
    $done = false;
    if (preg_match('/<([a-z0-9]+)[^>]*\bid=["\']localocto-content["\'][^>]*>/i', $html, $m, PREG_OFFSET_CAPTURE)) {
        $html = lo_replace_element($html, $m[0][1], $m[1][0], $inner, $done);
    }
    if (!$done && preg_match('/<main\b[^>]*>/i', $html, $m, PREG_OFFSET_CAPTURE)) {
        $html = lo_replace_element($html, $m[0][1], 'main', $inner, $done);
    }
    if (!$done) {
        // No <main>: between the header and the footer
        $start = stripos($html, '</header>');
        $end = stripos($html, '<footer');
        if ($start !== false && $end !== false && $end > $start) {
            $start += strlen('</header>');
            $html = substr($html, 0, $start) . '<main>' . $inner . '</main>' . substr($html, $end);
        } else {
            $html = preg_replace('/(<body[^>]*>)/i', '$1<main>' . str_replace(array('\\', '$'), array('\\\\', '\\$'), $inner) . '</main>', $html, 1);
        }
    }
    // Links and styles of the template keep working from /blog/…/
    if (!preg_match('/<base\s/i', $html)) $html = preg_replace('/<head([^>]*)>/i', '<head$1><base href="' . lo_h($base) . '">', $html, 1);
    $head = '';
    $html = preg_replace('/<title>.*?<\/title>/is', '', $html);
    $html = preg_replace('/<meta[^>]+name=["\']description["\'][^>]*>\s*/i', '', $html);
    $html = preg_replace('/<link[^>]+rel=["\']canonical["\'][^>]*>\s*/i', '', $html);
    $html = preg_replace('/<meta[^>]+property=["\']og:(title|description|url|image|type)["\'][^>]*>\s*/i', '', $html);
    $head .= '<title>' . lo_h($title) . '</title><meta name="description" content="' . lo_h($desc) . '"><link rel="canonical" href="' . lo_h($url) . '">';
    $head .= '<meta property="og:type" content="article"><meta property="og:title" content="' . lo_h($title) . '"><meta property="og:description" content="' . lo_h($desc) . '"><meta property="og:url" content="' . lo_h($url) . '">';
    if ($image) $head .= '<meta property="og:image" content="' . lo_h($image) . '">';
    return preg_replace('/<\/head>/i', str_replace(array('\\', '$'), array('\\\\', '\\$'), $head) . '</head>', $html, 1);
}

/** Replaces the inside of the element that starts at $pos (same tag name, nesting counted) */
function lo_replace_element($html, $pos, $tag, $inner, &$done) {
    $openEnd = strpos($html, '>', $pos);
    if ($openEnd === false) return $html;
    $depth = 1;
    $i = $openEnd + 1;
    while ($depth > 0 && preg_match('/<(\/?)' . preg_quote($tag, '/') . '\b[^>]*>/i', $html, $m, PREG_OFFSET_CAPTURE, $i)) {
        $depth += $m[1][0] === '/' ? -1 : 1;
        if ($depth === 0) {
            $done = true;
            return substr($html, 0, $openEnd + 1) . $inner . substr($html, $m[0][1]);
        }
        $i = $m[0][1] + strlen($m[0][0]);
    }
    return $html;
}

function lo_post($url, $json) {
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, array(CURLOPT_POST => true, CURLOPT_POSTFIELDS => $json, CURLOPT_HTTPHEADER => array('Content-Type: application/json'), CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 45));
        $out = curl_exec($ch);
        $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $err = curl_error($ch);
        curl_close($ch);
        return array('code' => $code, 'data' => json_decode((string) $out, true), 'err' => $err);
    }
    $ctx = stream_context_create(array('http' => array('method' => 'POST', 'header' => "Content-Type: application/json\r\n", 'content' => $json, 'timeout' => 45, 'ignore_errors' => true)));
    $out = @file_get_contents($url, false, $ctx);
    $code = 0;
    foreach ($http_response_header ?? array() as $h) if (preg_match('#^HTTP/\S+\s+(\d+)#', $h, $m)) $code = (int) $m[1];
    return array('code' => $code, 'data' => json_decode((string) $out, true), 'err' => $out === false ? 'no response' : '');
}

function lo_save($root, $report) {
    $report += array('created' => 0, 'updated' => 0, 'removed' => 0, 'total' => 0, 'sections' => array());
    @file_put_contents($root . '/.localocto-last.json', json_encode($report));
    return $report;
}
