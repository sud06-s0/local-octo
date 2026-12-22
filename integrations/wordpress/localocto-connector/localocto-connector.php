<?php
// integrations/wordpress/localocto-connector/localocto-connector.php
/**
 * Plugin Name: Local Octo Connector
 * Description: Keeps this website up to date from Local Octo: blog articles as real posts (with featured image and SEO description), and FAQ, Google reviews and gallery sections — no login needed after setup.
 * Version: 1.0.0
 * Author: Local Octo
 * Requires at least: 5.6
 * Requires PHP: 7.4
 * License: GPLv2 or later
 */

if (!defined('ABSPATH')) exit;

define('LOCALOCTO_VERSION', '1.0.0');
define('LOCALOCTO_API', 'https://cdvtkvfpcjgmujbswgei.supabase.co/functions/v1/site-sync');
// New articles' featured images downloaded per sync (the rest come on the next syncs)
define('LOCALOCTO_IMAGES_PER_RUN', 12);

/* ---------- schedule: every hour (and whenever Local Octo calls the site) ---------- */

register_activation_hook(__FILE__, function () {
    if (!wp_next_scheduled('localocto_sync_event')) wp_schedule_event(time() + 60, 'hourly', 'localocto_sync_event');
});
register_deactivation_hook(__FILE__, function () {
    wp_clear_scheduled_hook('localocto_sync_event');
});
add_action('localocto_sync_event', 'localocto_sync');

// Local Octo calls this each hour while updates are on: POST /wp-json/localocto/v1/sync { key }
add_action('rest_api_init', function () {
    register_rest_route('localocto/v1', '/sync', array(
        'methods' => 'POST',
        'permission_callback' => '__return_true',
        'callback' => function (WP_REST_Request $req) {
            $key = (string) get_option('localocto_key', '');
            $given = (string) $req->get_param('key');
            if ($key === '' || !hash_equals($key, $given)) return new WP_REST_Response(array('error' => 'Wrong key'), 403);
            return new WP_REST_Response(localocto_sync(), 200);
        },
    ));
});

/* ---------- the sync ---------- */

function localocto_sync() {
    $key = (string) get_option('localocto_key', '');
    if ($key === '') return array('error' => 'No connection key');
    if (get_transient('localocto_running')) return array('error' => 'A sync is already running');
    set_transient('localocto_running', 1, 5 * MINUTE_IN_SECONDS);
    if (function_exists('set_time_limit')) @set_time_limit(180);

    $res = wp_remote_post(LOCALOCTO_API, array(
        'timeout' => 45,
        'headers' => array('Content-Type' => 'application/json'),
        'body' => wp_json_encode(array(
            'key' => $key,
            'kind' => 'wordpress',
            'siteUrl' => home_url('/'),
            'endpoint' => rest_url('localocto/v1/sync'),
            'version' => LOCALOCTO_VERSION,
            'report' => get_option('localocto_last', new stdClass()),
        )),
    ));

    $status = array('at' => current_time('mysql'));
    if (is_wp_error($res)) {
        $status['state'] = 'error';
        $status['message'] = $res->get_error_message();
        return localocto_done($status, array('error' => $status['message']));
    }
    $code = wp_remote_retrieve_response_code($res);
    $data = json_decode(wp_remote_retrieve_body($res), true);
    if ($code === 401) {
        $status['state'] = 'not_connected';
        $status['message'] = 'Not connected to Local Octo (disconnected in the app, or the business was removed). Your existing posts and sections stay as they are.';
        return localocto_done($status, array('error' => 'not_connected'));
    }
    if ($code !== 200 || !is_array($data)) {
        $status['state'] = 'error';
        $status['message'] = 'Local Octo answered ' . $code;
        return localocto_done($status, array('error' => $status['message']));
    }
    if (!empty($data['paused'])) {
        $status['state'] = 'paused';
        $status['message'] = 'Updates are stopped in Local Octo. Everything stays as it is until they are resumed.';
        return localocto_done($status, array('paused' => true));
    }

    // Sections for the shortcodes
    $sections = isset($data['sections']) && is_array($data['sections']) ? $data['sections'] : array();
    update_option('localocto_sections', $sections, false);

    // Articles → posts
    $report = localocto_sync_posts(isset($data['posts']) && is_array($data['posts']) ? $data['posts'] : array());
    $report['sections'] = array_keys(array_filter($sections));
    $status['state'] = 'ok';
    $status['message'] = sprintf('%d articles (%d new, %d updated, %d removed)', $report['total'], $report['created'], $report['updated'], $report['removed']);
    return localocto_done($status, $report);
}

function localocto_done($status, $report) {
    update_option('localocto_status', $status, false);
    update_option('localocto_last', $report, false);
    delete_transient('localocto_running');
    return $report;
}

function localocto_find_post($slug) {
    $q = get_posts(array(
        'post_type' => 'post',
        'post_status' => array('publish', 'draft', 'pending', 'private', 'future', 'trash'),
        'meta_key' => '_localocto_slug',
        'meta_value' => $slug,
        'numberposts' => 1,
        'fields' => 'ids',
        'suppress_filters' => true,
    ));
    return $q ? (int) $q[0] : 0;
}

function localocto_sync_posts($posts) {
    $created = 0; $updated = 0; $removed = 0; $images = 0;
    $cat = (int) get_option('localocto_category', 0);
    $keep = array();
    foreach ($posts as $p) {
        $slug = isset($p['slug']) ? sanitize_title($p['slug']) : '';
        if ($slug === '' || empty($p['title'])) continue;
        $keep[] = $slug;
        $id = localocto_find_post($slug);
        $hash = (string) ($p['hash'] ?? '');
        $postarr = array(
            'post_type' => 'post',
            'post_status' => 'publish',
            'post_title' => wp_strip_all_tags($p['title']),
            'post_name' => $slug,
            'post_content' => (string) ($p['html'] ?? ''),
            'post_excerpt' => wp_strip_all_tags((string) ($p['excerpt'] ?? '')),
        );
        if (!empty($p['publishedAt'])) {
            $t = strtotime($p['publishedAt']);
            if ($t) {
                $postarr['post_date_gmt'] = gmdate('Y-m-d H:i:s', $t);
                $postarr['post_date'] = get_date_from_gmt($postarr['post_date_gmt']);
            }
        }
        if ($cat > 0) $postarr['post_category'] = array($cat);
        if ($id) {
            $changed = get_post_meta($id, '_localocto_hash', true) !== $hash || get_post_status($id) !== 'publish';
            if ($changed) {
                $postarr['ID'] = $id;
                if (get_post_status($id) === 'trash') wp_untrash_post($id);
                wp_update_post(wp_slash($postarr));
                $updated++;
            }
        } else {
            $id = wp_insert_post(wp_slash($postarr), true);
            if (is_wp_error($id)) continue;
            $created++;
        }
        update_post_meta($id, '_localocto_slug', $slug);
        update_post_meta($id, '_localocto_hash', $hash);
        $desc = wp_strip_all_tags((string) ($p['description'] ?? ''));
        $kw = wp_strip_all_tags((string) ($p['keyword'] ?? ''));
        update_post_meta($id, '_localocto_desc', $desc);
        // SEO plugins, when used
        update_post_meta($id, '_yoast_wpseo_metadesc', $desc);
        update_post_meta($id, 'rank_math_description', $desc);
        if ($kw !== '') {
            update_post_meta($id, '_yoast_wpseo_focuskw', $kw);
            update_post_meta($id, 'rank_math_focus_keyword', $kw);
        }
        // Featured image (downloaded once per image)
        $img = (string) ($p['image'] ?? '');
        if ($img !== '' && get_post_meta($id, '_localocto_image', true) !== $img && $images < LOCALOCTO_IMAGES_PER_RUN) {
            $images++;
            $att = localocto_sideload($img, $id, (string) ($p['imageAlt'] ?? $p['title']));
            if ($att) {
                set_post_thumbnail($id, $att);
                update_post_meta($id, '_localocto_image', $img);
            }
        }
    }
    // Articles deleted in Local Octo: moved to the bin (only posts this plugin made)
    $mine = get_posts(array('post_type' => 'post', 'post_status' => array('publish', 'draft', 'pending', 'private', 'future'), 'meta_key' => '_localocto_slug', 'numberposts' => -1, 'fields' => 'ids', 'suppress_filters' => true));
    foreach ($mine as $mid) {
        if (!in_array(get_post_meta($mid, '_localocto_slug', true), $keep, true)) {
            wp_trash_post($mid);
            $removed++;
        }
    }
    return array('created' => $created, 'updated' => $updated, 'removed' => $removed, 'total' => count($keep));
}

function localocto_sideload($url, $post_id, $alt) {
    require_once ABSPATH . 'wp-admin/includes/media.php';
    require_once ABSPATH . 'wp-admin/includes/file.php';
    require_once ABSPATH . 'wp-admin/includes/image.php';
    $tmp = download_url($url, 30);
    if (is_wp_error($tmp)) return 0;
    $name = basename(parse_url($url, PHP_URL_PATH));
    if (!preg_match('/\.(jpe?g|png|webp|gif)$/i', $name)) $name = sanitize_title($alt) . '.jpg';
    $att = media_handle_sideload(array('name' => $name, 'tmp_name' => $tmp), $post_id, $alt);
    if (is_wp_error($att)) {
        @unlink($tmp);
        return 0;
    }
    update_post_meta($att, '_wp_attachment_image_alt', sanitize_text_field($alt));
    return (int) $att;
}

/* ---------- sections: [localocto_faq] [localocto_reviews] [localocto_gallery] ---------- */

foreach (array('faq', 'reviews', 'gallery') as $localocto_w) {
    add_shortcode('localocto_' . $localocto_w, function () use ($localocto_w) {
        $s = get_option('localocto_sections', array());
        return is_array($s) && !empty($s[$localocto_w]) ? $s[$localocto_w] : '';
    });
}

// SEO description for the articles when no SEO plugin writes one
add_action('wp_head', function () {
    if (!is_singular('post') || defined('WPSEO_VERSION') || class_exists('RankMath')) return;
    $d = get_post_meta(get_queried_object_id(), '_localocto_desc', true);
    if ($d) echo '<meta name="description" content="' . esc_attr($d) . '">' . "\n";
}, 1);

/* ---------- Settings → Local Octo ---------- */

add_action('admin_menu', function () {
    add_options_page('Local Octo', 'Local Octo', 'manage_options', 'localocto', 'localocto_settings_page');
});

add_action('admin_post_localocto_save', function () {
    if (!current_user_can('manage_options')) wp_die('Not allowed');
    check_admin_referer('localocto_save');
    $key = isset($_POST['localocto_key']) ? strtolower(trim(sanitize_text_field(wp_unslash($_POST['localocto_key'])))) : '';
    update_option('localocto_key', preg_match('/^[a-f0-9]{40}$/', $key) ? $key : '', false);
    update_option('localocto_category', isset($_POST['localocto_category']) ? (int) $_POST['localocto_category'] : 0, false);
    if (!wp_next_scheduled('localocto_sync_event')) wp_schedule_event(time() + 3600, 'hourly', 'localocto_sync_event');
    if (get_option('localocto_key')) localocto_sync();
    wp_safe_redirect(admin_url('options-general.php?page=localocto&saved=1'));
    exit;
});

add_action('admin_post_localocto_sync_now', function () {
    if (!current_user_can('manage_options')) wp_die('Not allowed');
    check_admin_referer('localocto_sync_now');
    delete_transient('localocto_running');
    localocto_sync();
    wp_safe_redirect(admin_url('options-general.php?page=localocto&synced=1'));
    exit;
});

function localocto_settings_page() {
    $key = (string) get_option('localocto_key', '');
    $st = get_option('localocto_status', array());
    $colors = array('ok' => '#0a7a3d', 'paused' => '#9a6700', 'not_connected' => '#b42318', 'error' => '#b42318');
    ?>
    <div class="wrap">
        <h1>Local Octo</h1>
        <p style="font-size:14px;max-width:760px">Blog articles from Local Octo are added here as posts (with featured image and SEO description) and kept up to date every hour. Put the sections where you want them with these shortcodes: <code>[localocto_faq]</code> <code>[localocto_reviews]</code> <code>[localocto_gallery]</code>.</p>
        <?php if (isset($_GET['saved'])) echo '<div class="notice notice-success"><p>Saved.</p></div>'; ?>
        <?php if (isset($_GET['synced'])) echo '<div class="notice notice-success"><p>Synced.</p></div>'; ?>
        <?php if (!empty($st['state'])) : ?>
            <p style="font-size:15px"><b style="color:<?php echo esc_attr($colors[$st['state']] ?? '#333'); ?>">
                <?php echo esc_html(array('ok' => 'Connected', 'paused' => 'Updates stopped', 'not_connected' => 'Not connected', 'error' => 'Last sync failed')[$st['state']] ?? $st['state']); ?>
            </b> — <?php echo esc_html($st['message'] ?? ''); ?> <span style="color:#666">(<?php echo esc_html($st['at'] ?? ''); ?>)</span></p>
        <?php endif; ?>
        <form method="post" action="<?php echo esc_url(admin_url('admin-post.php')); ?>">
            <input type="hidden" name="action" value="localocto_save">
            <?php wp_nonce_field('localocto_save'); ?>
            <table class="form-table">
                <tr><th><label for="localocto_key">Connection key</label></th>
                    <td><input id="localocto_key" name="localocto_key" type="text" class="regular-text code" value="<?php echo esc_attr($key); ?>" placeholder="From Local Octo → Website & AI SEO → Website connection">
                        <p class="description">Copy it from Local Octo. Saving connects the site and adds the articles straight away.</p></td></tr>
                <tr><th><label for="localocto_category">Category for articles</label></th>
                    <td><?php wp_dropdown_categories(array('name' => 'localocto_category', 'id' => 'localocto_category', 'selected' => (int) get_option('localocto_category', 0), 'hide_empty' => 0, 'show_option_none' => 'Default category', 'option_none_value' => 0)); ?></td></tr>
            </table>
            <?php submit_button('Save and connect'); ?>
        </form>
        <?php if ($key) : ?>
            <form method="post" action="<?php echo esc_url(admin_url('admin-post.php')); ?>">
                <input type="hidden" name="action" value="localocto_sync_now">
                <?php wp_nonce_field('localocto_sync_now'); ?>
                <?php submit_button('Sync now', 'secondary'); ?>
            </form>
        <?php endif; ?>
    </div>
    <?php
}
