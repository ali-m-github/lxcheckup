<?php
/**
 * LX CheckUp API proxy
 *
 * The frontend (index.html) calls relative endpoints like:
 *   api.php?endpoint=orders.php&limit=500&offset=0&...
 *
 * This file forwards the request to the Libanex internal API on
 * https://libanex.seedbox.cfd/api/internal/v1/<endpoint>, attaching the
 * API key server-side so the key never reaches the browser.
 *
 * A separate whitelist of write endpoints is allowed for POST only
 * (currently just deliver_orders.php).
 */

declare(strict_types=1);

$API_BASE = "https://libanex.seedbox.cfd/api/internal/v1";
$API_KEY  = getenv("LX_INTERNAL_API_KEY");
if (!$API_KEY) {
    http_response_code(500);
    echo json_encode(array("success" => false, "error" => "Server misconfigured: LX_INTERNAL_API_KEY is not set"));
    exit;
}

// GET (read-only) whitelist — unchanged behaviour
$ALLOWED = array("health.php", "orders.php", "drivers.php", "sellers.php");
// POST (write) whitelist — separate, minimal: only the new deliver endpoint
$ALLOWED_POST = array("deliver_orders.php");

header("Content-Type: application/json; charset=utf-8");
header("Cache-Control: no-store");

function fail(int $code, string $msg): void {
    http_response_code($code);
    echo json_encode(array("success" => false, "error" => $msg));
    exit;
}

$method = $_SERVER["REQUEST_METHOD"] ?? "GET";
$endpoint = isset($_GET["endpoint"]) ? (string)$_GET["endpoint"] : "";

$isPost = ($method === "POST");
if ($isPost) {
    if (!in_array($endpoint, $ALLOWED_POST, true)) {
        fail(400, "Unknown or disallowed POST endpoint");
    }
} else {
    if ($method !== "GET") {
        fail(405, "Method not allowed");
    }
    if (!in_array($endpoint, $ALLOWED, true)) {
        fail(400, "Unknown or disallowed endpoint");
    }
}

// Build query string from remaining params (everything except 'endpoint')
$params = $_GET;
unset($params["endpoint"]);
$query = http_build_query($params);

$url = $API_BASE . "/" . $endpoint . ($query !== "" ? "?" . $query : "");

$ch = curl_init($url);
$opts = array(
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 60,
    CURLOPT_CONNECTTIMEOUT => 10,
    CURLOPT_HTTPHEADER => array(
        "Authorization: Bearer " . $API_KEY,
        "Accept: application/json",
        "User-Agent: LXCheckUp/1.0",
    ),
    CURLOPT_SSL_VERIFYPEER => true,
    CURLOPT_SSL_VERIFYHOST => 2,
);
if ($isPost) {
    // Forward the JSON body untouched (the upstream endpoint parses it).
    $rawBody = file_get_contents("php://input");
    $opts[CURLOPT_POST] = true;
    $opts[CURLOPT_POSTFIELDS] = ($rawBody !== "" && $rawBody !== false) ? $rawBody : "{}";
    $opts[CURLOPT_HTTPHEADER][] = "Content-Type: application/json";
}
curl_setopt_array($ch, $opts);

$body = curl_exec($ch);
$curlErr = curl_error($ch);
$httpCode = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
curl_close($ch);

if ($body === false) {
    fail(502, "Upstream request failed: " . $curlErr);
}

// Pass through the upstream status and body unchanged
http_response_code($httpCode > 0 ? $httpCode : 200);
echo $body;