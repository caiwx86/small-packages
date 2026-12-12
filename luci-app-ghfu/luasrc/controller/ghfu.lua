-- SPDX-License-Identifier: GPL-3.0-only
-- Copyright (C) 2026 smallprogram
-- Repository: https://github.com/smallprogram/luci-app-ghfu

module("luci.controller.ghfu", package.seeall)

local http = require "luci.http"
local jsonc = require "luci.jsonc"
local i18n = require "luci.i18n"
local uci = require("luci.model.uci").cursor()
local fs = require "nixio.fs"
local sys = require "luci.sys"
local util = require "luci.util"

local CFG = "ghfu"
local SEC = "main"
local tr = i18n.translate

local function json_resp(tbl)
    http.prepare_content("application/json")
    http.write_json(tbl)
end

local function to_bool(v)
    return v == "1" or v == "true" or v == "on" or v == "yes"
end

local function trim(s)
    if not s then
        return ""
    end
    return (s:gsub("^%s+", ""):gsub("%s+$", ""))
end

local function read_lines(path)
    local f = io.open(path, "r")
    if not f then
        return {}
    end

    local lines = {}
    for line in f:lines() do
        lines[#lines + 1] = line
    end
    f:close()
    return lines
end

local function human_bytes(n)
    n = tonumber(n) or 0
    if n < 0 then
        n = 0
    end
    local units = { "B", "KB", "MB", "GB", "TB" }
    local idx = 1
    while n >= 1024 and idx < #units do
        n = n / 1024
        idx = idx + 1
    end

    if idx == 1 then
        return string.format("%d %s", math.floor(n + 0.5), units[idx])
    end

    return string.format("%.2f %s", n, units[idx])
end

local DEFAULT_VALID_EXTS = ".img .img.gz .bin .tar .itb .trx .chk .dlf .ari"

local DEFAULT_FETCH_TIMEOUT = 15
local DEFAULT_CACHE_TTL = 120
local CACHE_FILE = "/tmp/ghfu-release-cache.json"
local CACHE_VERSION = 2
local UA_HEADER = "User-Agent: luci-app-ghfu"

local function migrate_legacy_filter_cfg()
    if not uci:get(CFG, SEC) then
        return
    end

    local changed = false

    if uci:get(CFG, SEC, "filter_ext_enabled") == nil then
        uci:set(CFG, SEC, "filter_ext_enabled", "1")
        changed = true
    end

    local valid_extensions = uci:get(CFG, SEC, "valid_extensions")
    if not valid_extensions or trim(valid_extensions) == "" then
        uci:set(CFG, SEC, "valid_extensions", DEFAULT_VALID_EXTS)
        changed = true
    end

    if uci:get(CFG, SEC, "cache_ttl") == nil then
        uci:set(CFG, SEC, "cache_ttl", tostring(DEFAULT_CACHE_TTL))
        changed = true
    end

    if uci:get(CFG, SEC, "github_token") == nil then
        uci:set(CFG, SEC, "github_token", "")
        changed = true
    end

    if uci:get(CFG, SEC, "search_keyword") == nil then
        uci:set(CFG, SEC, "search_keyword", "")
        changed = true
    end

    if uci:get(CFG, SEC, "filter_prefix_enabled") ~= nil then
        uci:delete(CFG, SEC, "filter_prefix_enabled")
        changed = true
    end
    if uci:get(CFG, SEC, "filter_prefix") ~= nil then
        uci:delete(CFG, SEC, "filter_prefix")
        changed = true
    end
    if uci:get(CFG, SEC, "filter_min_size_enabled") ~= nil then
        uci:delete(CFG, SEC, "filter_min_size_enabled")
        changed = true
    end
    if uci:get(CFG, SEC, "filter_min_size") ~= nil then
        uci:delete(CFG, SEC, "filter_min_size")
        changed = true
    end

    if changed then
        uci:commit(CFG)
    end
end

local function get_cfg()
    migrate_legacy_filter_cfg()
    return {
        github_repo = uci:get(CFG, SEC, "github_repo") or "smallprogram/OpenWrtAction",
        github_token = uci:get(CFG, SEC, "github_token") or "",
        search_keyword = uci:get(CFG, SEC, "search_keyword") or "",
        selected_release = uci:get(CFG, SEC, "selected_release") or "",
        keep_config = uci:get(CFG, SEC, "keep_config") or "1",
        fetch_timeout = uci:get(CFG, SEC, "fetch_timeout") or tostring(DEFAULT_FETCH_TIMEOUT),
        cache_ttl = uci:get(CFG, SEC, "cache_ttl") or tostring(DEFAULT_CACHE_TTL),
        filter_ext_enabled = uci:get(CFG, SEC, "filter_ext_enabled") or "1",
        valid_extensions = uci:get(CFG, SEC, "valid_extensions") or DEFAULT_VALID_EXTS
    }
end

-- Config as it may be sent to the browser: the GitHub token never leaves the device.
local function public_cfg()
    local cfg = get_cfg()
    local token = trim(cfg.github_token or "")
    cfg.github_token = nil
    cfg.github_token_set = (token ~= "")
    if token == "" then
        cfg.github_token_hint = ""
    elseif #token > 8 then
        cfg.github_token_hint = token:sub(1, 4) .. "..." .. token:sub(-4)
    else
        cfg.github_token_hint = "***"
    end
    return cfg
end

local function utf8_truncate(s, maxchars)
    local i, n = 1, 0
    while i <= #s and n < maxchars do
        local b = s:byte(i)
        local step = 1
        if b >= 0xF0 then
            step = 4
        elseif b >= 0xE0 then
            step = 3
        elseif b >= 0xC0 then
            step = 2
        end
        i = i + step
        n = n + 1
    end
    return s:sub(1, i - 1)
end

-- User defined fixed search keyword: single line, trimmed, at most 64 characters.
local function normalize_keyword(kw)
    kw = trim(kw or "")
    kw = kw:gsub("[\r\n\t]+", " "):gsub("%s+", " ")
    kw = trim(kw)
    return utf8_truncate(kw, 64)
end

-- Write only when a value actually changes: avoid rewriting flash on every poll.
local function set_cfg(opts)
    opts = opts or {}

    if not uci:get(CFG, SEC) then
        uci:section(CFG, "ghfu", SEC, {})
    end

    local changed = false
    local function put(key, value)
        if value == nil then
            return
        end
        value = tostring(value)
        if tostring(uci:get(CFG, SEC, key) or "") ~= value then
            uci:set(CFG, SEC, key, value)
            changed = true
        end
    end

    if opts.repo ~= nil and opts.repo ~= "" then
        put("github_repo", opts.repo)
    end

    if opts.github_token ~= nil and opts.github_token ~= "__UNCHANGED__" then
        put("github_token", trim(opts.github_token))
    end

    if opts.search_keyword ~= nil then
        put("search_keyword", normalize_keyword(opts.search_keyword))
    end

    if opts.selected_release ~= nil then
        put("selected_release", opts.selected_release)
    end

    if opts.keep_config ~= nil then
        put("keep_config", opts.keep_config)
    end

    if opts.fetch_timeout ~= nil then
        local t = tonumber(opts.fetch_timeout)
        if t and t >= 5 and t <= 300 then
            put("fetch_timeout", tostring(math.floor(t)))
        end
    end

    if opts.cache_ttl ~= nil then
        local t = tonumber(opts.cache_ttl)
        if t and t >= 0 and t <= 3600 then
            put("cache_ttl", tostring(math.floor(t)))
        end
    end

    if opts.filter_ext_enabled ~= nil then
        put("filter_ext_enabled", to_bool(opts.filter_ext_enabled) and "1" or "0")
    end

    if opts.valid_extensions ~= nil then
        local v = trim(opts.valid_extensions)
        v = v:gsub("[\r\n]+", " "):gsub("%s+", " ")
        put("valid_extensions", v)
    end

    if changed then
        uci:commit(CFG)
    end
end
local function get_install_epoch()
    -- Prefer dedicated flash timestamp written by uci-defaults on every post-flash boot
    local f = io.open("/etc/ghfu_flash_epoch", "r")
    if f then
        local v = f:read("*l")
        f:close()
        local epoch = tonumber(v)
        if epoch and epoch > 0 then
            return epoch
        end
    end
    -- Fallback: mtime of /etc/openwrt_version
    local st = fs.stat("/etc/openwrt_version")
    if st and st.mtime then
        return tonumber(st.mtime) or 0
    end
    return 0
end

local function epoch_to_iso_utc(epoch)
    if not epoch or epoch <= 0 then
        return ""
    end
    return os.date("!%Y-%m-%dT%H:%M:%SZ", epoch)
end

local function epoch_to_local_string(epoch)
    if not epoch or epoch <= 0 then
        return ""
    end
    return os.date("%Y-%m-%d %H:%M:%S", epoch)
end

local function get_tz_offset_minutes()
    local z = os.date("%z") or "+0000"
    local sign, hh, mm = z:match("([%+%-])(%d%d)(%d%d)")
    if not sign then
        return 0
    end

    local v = (tonumber(hh) or 0) * 60 + (tonumber(mm) or 0)
    if sign == "-" then
        v = -v
    end
    return v
end

local function normalize_repo(repo)
    repo = trim(repo)
    repo = repo:gsub("^https://github.com/", "")
    repo = repo:gsub("^http://github.com/", "")
    repo = repo:gsub("^github.com/", "")
    repo = repo:gsub("/*$", "")
    return repo
end

local function normalize_version(v)
    v = trim(v or "")
    if v == "" then
        return ""
    end

    v = v:gsub("^luci%-app%-ghfu[-%s]+", "")
    local token = v:match("([0-9][%w%.%+%-%_~]*)")
    return token or ""
end

local function read_first_line(path)
    local f = io.open(path, "r")
    if not f then
        return ""
    end
    local line = f:read("*l") or ""
    f:close()
    return trim(line)
end

local function read_apk_db_version(path)
    local f = io.open(path, "r")
    if not f then
        return ""
    end

    local found = false
    for line in f:lines() do
        if line == "P:luci-app-ghfu" then
            found = true
        elseif found and line:match("^V:") then
            f:close()
            return normalize_version(line:sub(3))
        elseif found and line == "" then
            found = false
        end
    end
    f:close()
    return ""
end

local function get_app_version()
    local apk_db_ver = read_apk_db_version("/lib/apk/db/installed")
    if apk_db_ver ~= "" then
        return apk_db_ver
    end

    apk_db_ver = read_apk_db_version("/usr/lib/apk/db/installed")
    if apk_db_ver ~= "" then
        return apk_db_ver
    end

    local opkg_ctrl_ver = normalize_version(sys.exec("sh -c \"awk -F': ' '/^Version:/{print $2; exit}' /usr/lib/opkg/info/luci-app-ghfu.control 2>/dev/null\""))
    if opkg_ctrl_ver ~= "" then
        return opkg_ctrl_ver
    end

    local opkg_status_ver = normalize_version(sys.exec("sh -c \"awk 'BEGIN{f=0} /^Package: luci-app-ghfu$/{f=1;next} f&&/^Version:/{sub(/^Version: /,\"\"); print; exit} f&&/^$/{f=0}' /usr/lib/opkg/status 2>/dev/null\""))
    if opkg_status_ver ~= "" then
        return opkg_status_ver
    end

    local apk_line_ver = normalize_version(sys.exec("sh -c \"apk info -v luci-app-ghfu 2>/dev/null | head -n1\""))
    if apk_line_ver ~= "" then
        return apk_line_ver
    end

    local opkg_ver = normalize_version(sys.exec("sh -c \"opkg status luci-app-ghfu 2>/dev/null | awk -F': ' '/^Version:/{print $2; exit}'\""))
    if opkg_ver ~= "" then
        return opkg_ver
    end

    local verfile = normalize_version(read_first_line("/usr/share/ghfu/version"))
    if verfile ~= "" then
        return verfile
    end

    return ""
end

-- ---------------------------------------------------------------------------
-- GitHub release fetching
--
-- The unauthenticated GitHub REST API only allows 60 requests per hour per IP
-- address. Firmware listing must therefore not depend on a fresh API call:
--
--   * successful responses are cached (TTL), so opening the page repeatedly
--     does not consume quota;
--   * conditional requests are used (If-None-Match), because a "304 Not
--     Modified" answer does NOT count against the rate limit;
--   * when the API is rate limited or unreachable, the public GitHub web
--     endpoints (releases.atom + expanded_assets) are used, which are not
--     rate limited and carry the same asset names, sizes and digests;
--   * HTTP errors are classified so the UI reports the real cause instead of
--     the generic "please check your network connection".
-- ---------------------------------------------------------------------------

local function parse_assets(raw_assets)
    local assets = {}
    if not raw_assets or type(raw_assets) ~= "table" then
        return assets
    end

    local tmp = {}
    for k, a in pairs(raw_assets) do
        if type(a) == "table" then
            local digest_raw = tostring(a.digest or "")
            local sha256_val = digest_raw:match("^sha256:([a-f0-9]+)$") or ""
            tmp[#tmp + 1] = {
                idx = tonumber(k) or (1000000 + #tmp),
                name = a.name or "",
                url = a.browser_download_url or "",
                size = a.size or 0,
                sha256 = sha256_val
            }
        end
    end

    table.sort(tmp, function(x, y)
        return (x.idx or 0) < (y.idx or 0)
    end)

    for _, a in ipairs(tmp) do
        assets[#assets + 1] = {
            name = a.name,
            url = a.url,
            size = a.size,
            sha256 = a.sha256
        }
    end

    return assets
end

local function release_from_obj(obj)
    return {
        tag_name = obj.tag_name or "",
        release_name = obj.name or obj.tag_name or "",
        published_at = obj.published_at or "",
        html_url = obj.html_url or "",
        assets = parse_assets(obj.assets)
    }
end

local function shq(s)
    return util.shellquote(tostring(s))
end

local function read_file(path)
    local f = io.open(path, "rb")
    if not f then
        return nil
    end
    local data = f:read("*a")
    f:close()
    return data
end

local function write_file_atomic(path, data)
    if not data then
        return false
    end
    local tmp = path .. ".tmp"
    local ok, err = pcall(function()
        return fs.writefile(tmp, data)
    end)
    if not ok then
        return false
    end
    local written = fs.readfile(tmp)
    if not written then
        return false
    end
    return (os.rename(tmp, path) and true) or false
end

local function html_unescape(s)
    s = tostring(s or "")
    s = s:gsub("&#(%d+);", function(n)
        local v = tonumber(n)
        if v and v > 31 and v < 256 then
            return string.char(v)
        end
        return ""
    end)
    s = s:gsub("&lt;", "<"):gsub("&gt;", ">"):gsub("&quot;", '"'):gsub("&apos;", "'")
    s = s:gsub("&amp;", "&")
    return s
end

local function url_encode_segment(s)
    return (tostring(s or ""):gsub("[^%w%._%-]", function(c)
        return string.format("%%%02X", string.byte(c))
    end))
end

local function url_decode(s)
    return (tostring(s or ""):gsub("%%(%x%x)", function(h)
        return string.char(tonumber(h, 16))
    end))
end

local function parse_size_text(txt)
    if not txt then
        return 0
    end
    local num, unit = txt:match("([%d%.]+)%s*([KMGTP]?)i?B")
    if not num then
        return 0
    end
    local n = tonumber(num)
    if not n then
        return 0
    end
    local mult = { [""] = 1, K = 1024, M = 1048576, G = 1073741824, T = 1099511627776 }
    return math.floor(n * (mult[unit] or 1))
end

local function parse_http_meta(meta)
    meta = tostring(meta or "")
    local headers = {}
    local status = 0
    local errs = {}

    for line in meta:gmatch("[^\r\n]+") do
        local k, v = line:match("^%s*([%w%-]+):%s*(.-)%s*$")
        if k then
            headers[k:lower()] = v
        end
        local code = line:match("HTTP/%d%.%d%s+(%d%d%d)")
        if code then
            status = tonumber(code) or status
        end
        local low = line:lower()
        if low:find("error%s%d%d%d") or low:find("unable to ") or low:find("failed: ")
            or low:find("connection refused") or low:find("timed out") then
            errs[#errs + 1] = trim(line)
        end
    end

    return {
        status = status,
        headers = headers,
        rc = tonumber(meta:match("__RC__(%d+)")) or 1,
        err = table.concat(errs, " | ")
    }
end

-- Plain HTTP GET through GNU wget with full status/header capture.
local function http_get(url, timeout, extra_headers, opts)
    opts = opts or {}

    local t = math.floor(tonumber(timeout) or DEFAULT_FETCH_TIMEOUT)
    if t < 5 then t = 5 end
    if t > 300 then t = 300 end

    local args = { "wget", "-T", tostring(t), "-S", "-nv" }
    if opts.spider then
        args[#args + 1] = "--spider"
    else
        args[#args + 1] = "-O"
        args[#args + 1] = '"$d/body"'
    end

    for _, h in ipairs(extra_headers or {}) do
        args[#args + 1] = "--header=" .. shq(h)
    end
    args[#args + 1] = shq(url)

    local script = table.concat({
        'd=$(mktemp -d /tmp/ghfu_http.XXXXXX 2>/dev/null || { d=/tmp/ghfu_http.$$.$(date +%s); mkdir -p "$d"; })',
        table.concat(args, " ") .. ' 2>"$d/meta"',
        'echo "__RC__$?" >> "$d/meta"',
        'echo "$d"'
    }, "\n")

    local dir = trim(sys.exec("sh -c " .. shq(script)))
    if dir == "" or not dir:match("^/tmp/ghfu_http") then
        return { status = 0, headers = {}, rc = 1, err = "unable to run wget", body = "" }
    end

    local res = parse_http_meta(read_file(dir .. "/meta"))
    res.body = read_file(dir .. "/body") or ""
    sys.call("rm -rf " .. shq(dir))
    return res
end

local function http_problem(res)
    local status = tonumber(res and res.status) or 0
    if status == 200 or status == 304 then
        return nil
    end

    local h = (res and res.headers) or {}

    if status == 0 then
        local low = tostring((res or {}).err or ""):lower()
        if low:find("resolve") or low:find("name or service") or low:find("bad address") then
            return "dns"
        elseif low:find("certificate") or low:find("ssl") or low:find("tls") or low:find("pkix") then
            return "tls"
        elseif low:find("timed out") or low:find("timeout") then
            return "timeout"
        elseif low:find("refused") then
            return "refused"
        elseif low:find("no route") or low:find("unreachable") then
            return "unreachable"
        end
        return "network"
    end

    if status == 403 or status == 429 then
        local remaining = tonumber(h["x-ratelimit-remaining"] or "")
        local body_low = tostring((res or {}).body or ""):lower()
        if status == 429 or (remaining and remaining <= 0) or body_low:find("rate limit") then
            return "rate_limit"
        end
        return "forbidden"
    end

    if status == 401 then
        return "unauthorized"
    end
    if status == 404 then
        return "not_found"
    end
    if status >= 500 then
        return "server_error"
    end
    return "http_error"
end

local function problem_message(problem, res)
    res = res or {}
    local h = res.headers or {}

    if problem == "rate_limit" then
        local reset = tonumber(h["x-ratelimit-reset"] or "")
        local when_txt = ""
        if reset and reset > 0 then
            when_txt = " (" .. epoch_to_local_string(reset) .. ")"
        end
        return tr("GitHub API rate limit reached") .. when_txt .. tr(", the free limit is 60 requests per hour per IP. Fill in a GitHub token or wait for the limit to reset.")
    elseif problem == "not_found" then
        return tr("GitHub repository not found or is private")
    elseif problem == "dns" then
        return tr("DNS resolution failed, the device cannot resolve github.com")
    elseif problem == "tls" then
        return tr("HTTPS certificate verification failed, please check system time and ca-bundle")
    elseif problem == "timeout" then
        return tr("Connection to GitHub timed out")
    elseif problem == "refused" then
        return tr("Connection to GitHub was refused")
    elseif problem == "unreachable" then
        return tr("Network is unreachable")
    elseif problem == "unauthorized" then
        return tr("GitHub token is invalid or expired")
    elseif problem == "forbidden" then
        return tr("GitHub refused the request (HTTP 403)")
    elseif problem == "server_error" then
        return tr("GitHub server error, please retry later")
    elseif problem == "parse" then
        return tr("Failed to parse GitHub API response")
    elseif problem == "no_release" then
        return tr("No downloadable firmware was found in this repository")
    end

    return tr("Unable to fetch GitHub Release, please check your network connection")
end

local function load_release_cache()
    local raw = read_file(CACHE_FILE)
    if not raw or raw == "" then
        return nil
    end
    local obj = jsonc.parse(raw)
    if type(obj) ~= "table" or tonumber(obj.version) ~= CACHE_VERSION then
        return nil
    end
    return obj
end

local function save_release_cache(entry)
    if type(entry) ~= "table" then
        return
    end
    entry.version = CACHE_VERSION
    entry.saved_at = os.time()
    local ok, encoded = pcall(jsonc.stringify, entry)
    if ok and encoded then
        write_file_atomic(CACHE_FILE, encoded)
    end
end

local function parse_atom_entries(xml)
    local entries = {}
    if not xml then
        return entries
    end
    for body in xml:gmatch("<entry>(.-)</entry>") do
        local href = body:match('href="([^"]-releases/tag/[^"]-)"')
        if href then
            local tag = href:match("/releases/tag/([^/%?#]+)")
            if tag then
                entries[#entries + 1] = {
                    tag = url_decode(tag),
                    title = html_unescape(trim(body:match("<title>(.-)</title>") or tag)),
                    published_at = trim(body:match("<updated>(.-)</updated>") or "")
                }
            end
        end
    end
    return entries
end

-- Parse the same asset list served by github.com's own release page.
-- Not rate limited, and carries name / size / sha256 / download path.
local function parse_expanded_assets(html)
    local assets = {}
    if not html then
        return assets
    end

    for block in html:gmatch("<li%s[^>]-Box%-row[^>]->(.-)</li>") do
        local href = block:match('href="(/[^"]-releases/download/[^"]-)"')
        local name = block:match('class="text%-bold">%s*([^<]-)%s*</span>')
        if href and name and name ~= "" then
            local sha = block:match("sha256:(%x+)") or ""
            if #sha ~= 64 then
                sha = ""
            end
            assets[#assets + 1] = {
                name = html_unescape(name),
                url = "https://github.com" .. href,
                size = parse_size_text(block:match(">%s*([%d%.]+%s*[KMGTP]?i?B)%s*</span>")),
                sha256 = sha
            }
        end
    end

    return assets
end

local function fetch_previous_release_with_assets(repo, timeout, headers, exclude_tag)
    local releases_url = "https://api.github.com/repos/" .. repo .. "/releases?per_page=10"
    local res = http_get(releases_url, timeout, headers)
    if http_problem(res) then
        return nil
    end

    local rel_obj = jsonc.parse(res.body or "")
    if type(rel_obj) ~= "table" then
        return nil
    end

    local rel_tmp = {}
    for k, v in pairs(rel_obj) do
        if type(v) == "table" then
            rel_tmp[#rel_tmp + 1] = {
                idx = tonumber(k) or (1000000 + #rel_tmp),
                item = v
            }
        end
    end

    table.sort(rel_tmp, function(x, y)
        return (x.idx or 0) < (y.idx or 0)
    end)

    for _, r in ipairs(rel_tmp) do
        local candidate = release_from_obj(r.item)
        if candidate.tag_name ~= "" and candidate.tag_name ~= exclude_tag and #candidate.assets > 0 then
            return candidate
        end
    end

    return nil
end

-- Zero-quota channel: reads the public release web pages instead of the API.
-- Costs two requests, neither of which consumes GitHub API quota.
local function fetch_release_from_web(repo, timeout)
    local headers = { UA_HEADER, "Accept: application/atom+xml,text/html,*/*" }

    -- (a) Release feed: newest tag, publish time and release name in one request.
    --     It is much faster and more reliable than /releases/latest.
    local tag, published_at, release_name = nil, "", nil
    local atom = http_get("https://github.com/" .. repo .. "/releases.atom", timeout, headers)
    if atom.status == 404 then
        -- The web channel can prove a repository does not exist even while the
        -- API is rate limited, so report the real cause instead of a quota error.
        return nil, "not_found"
    end
    if atom.status == 200 and atom.body and atom.body ~= "" then
        local entries = parse_atom_entries(atom.body)
        if #entries > 0 then
            tag = entries[1].tag
            published_at = entries[1].published_at or ""
            release_name = entries[1].title
        end
    end

    -- (b) Feed unusable: /releases/latest answers with a 302 pointing at the tag.
    if not tag or tag == "" then
        local redir = http_get("https://github.com/" .. repo .. "/releases/latest", timeout, headers, { spider = true })
        local location = (redir.headers or {})["location"]
        if location then
            tag = location:match("/releases/tag/([^/%?#]+)")
            if tag then
                tag = url_decode(tag)
            end
        end
    end

    if not tag or tag == "" then
        return nil, "no_release"
    end

    -- (c) Asset list: the endpoint github.com's own release page loads.
    local page = http_get("https://github.com/" .. repo .. "/releases/expanded_assets/" .. url_encode_segment(tag), timeout, headers)
    local problem = http_problem(page)
    if problem then
        return nil, problem
    end

    local assets = parse_expanded_assets(page.body)
    if #assets == 0 then
        return nil, "no_release"
    end

    return {
        tag_name = tag,
        release_name = release_name or tag,
        published_at = published_at,
        html_url = "https://github.com/" .. repo .. "/releases/tag/" .. url_encode_segment(tag),
        assets = assets
    }
end

local WEB_FALLBACK_PROBLEMS = {
    rate_limit = true,
    forbidden = true,
    server_error = true,
    http_error = true,
    network = true,
    timeout = true
}

local function fetch_latest_release(repo, timeout, token, cache_ttl, force)
    token = trim(token or "")
    local ttl = tonumber(cache_ttl)
    if not ttl then ttl = DEFAULT_CACHE_TTL end
    if ttl < 0 then ttl = 0 end
    if ttl > 3600 then ttl = 3600 end

    local now = os.time()
    local cache = load_release_cache()
    local cache_valid = cache ~= nil and type(cache.payload) == "table" and cache.repo == repo
    local cache_age = 0
    if cache_valid then
        cache_age = now - (tonumber(cache.fetched_at) or 0)
        if cache_age < 0 then
            cache_age = 0
        end
    end

    -- 1) Fresh cache: no network access at all (unless the user forced a refresh).
    if not force and cache_valid and ttl > 0 and cache_age < ttl then
        return cache.payload, nil, {
            source = tostring(cache.source or "api"),
            cache_hit = true,
            cache_age = cache_age
        }
    end

    -- 2) Ask the API, conditionally when an ETag is known.
    local api_headers = { "Accept: application/vnd.github.full+json", UA_HEADER }
    if token ~= "" then
        api_headers[#api_headers + 1] = "Authorization: token " .. token
    end
    local etag = cache_valid and cache.etag or nil
    if etag and etag ~= "" and #etag < 200 and not etag:find("[\r\n]") then
        api_headers[#api_headers + 1] = "If-None-Match: " .. etag
    end

    local res = http_get("https://api.github.com/repos/" .. repo .. "/releases/latest", timeout, api_headers)
    local problem = http_problem(res)

    if not problem then
        if res.status == 304 then
            if cache_valid then
                cache.fetched_at = now
                save_release_cache(cache)
                return cache.payload, nil, {
                    source = tostring(cache.source or "api"),
                    cache_hit = true,
                    not_modified = true,
                    cache_age = 0
                }
            end
            problem = "parse"
        else
            local obj = jsonc.parse(res.body or "")
            if type(obj) ~= "table" then
                problem = "parse"
            elseif obj.message and not obj.tag_name then
                return nil, tostring(obj.message), { problem = "api", problem_msg = tostring(obj.message) }
            else
                local latest = release_from_obj(obj)
                local info = { source = "api", cache_hit = false }

                if #latest.assets == 0 then
                    -- Assets may still be uploading right after a build; look back.
                    local fallback = fetch_previous_release_with_assets(repo, timeout, api_headers, latest.tag_name)
                    if fallback then
                        latest = fallback
                        info.fallback_used = true
                    end
                end

                save_release_cache({
                    repo = repo,
                    fetched_at = now,
                    etag = (res.headers or {})["etag"],
                    source = "api",
                    payload = latest
                })

                return latest, nil, info
            end
        end
    end

    local rate_reset = tonumber((res.headers or {})["x-ratelimit-reset"] or "") or 0
    local degraded_info = {
        degraded = true,
        problem = problem,
        problem_msg = problem_message(problem, res),
        rate_limit_reset = rate_reset
    }

    -- 3) API unusable: fall back to the public web channel (no quota at all).
    if WEB_FALLBACK_PROBLEMS[problem] then
        local fb_timeout = math.min(tonumber(timeout) or DEFAULT_FETCH_TIMEOUT, 10)
        local fallback, fb_problem = fetch_release_from_web(repo, fb_timeout)
        if fallback then
            save_release_cache({
                repo = repo,
                fetched_at = now,
                etag = nil,
                source = "web",
                payload = fallback
            })
            degraded_info.source = "web"
            degraded_info.fallback_error = nil
            return fallback, nil, degraded_info
        end
        degraded_info.fallback_error = fb_problem
        -- Only the rate-limited API is unable to say whether the repository
        -- exists; for any other API error keep the more precise cause.
        if fb_problem == "not_found" and problem == "rate_limit" then
            degraded_info.problem = "not_found"
            degraded_info.problem_msg = problem_message("not_found", res)
        end
    end

    -- 4) Last resort: keep the page usable with the previous good answer.
    if cache_valid then
        degraded_info.source = tostring(cache.source or "api")
        degraded_info.cache_hit = true
        degraded_info.stale = true
        degraded_info.cache_age = cache_age
        return cache.payload, nil, degraded_info
    end

    degraded_info.degraded = false
    return nil, degraded_info.problem_msg, degraded_info
end

function index()
    if not fs.access("/etc/config/ghfu") then
        return
    end

    entry({"admin", "system", "ghfu"}, call("action_index"), _("GitHub Firmware Upgrade"), 65)
    entry({"admin", "system", "ghfu", "status"}, call("action_status")).leaf = true
    entry({"admin", "system", "ghfu", "local_status"}, call("action_local_status")).leaf = true
    entry({"admin", "system", "ghfu", "config"}, call("action_config")).leaf = true
    entry({"admin", "system", "ghfu", "download"}, call("action_download")).leaf = true
    entry({"admin", "system", "ghfu", "download_status"}, call("action_download_status")).leaf = true
    entry({"admin", "system", "ghfu", "upgrade"}, call("action_upgrade")).leaf = true
    entry({"admin", "system", "ghfu", "backup"}, call("action_backup")).leaf = true
end

function action_index()
    luci.template.render("ghfu/main", {
        app_version = get_app_version()
    })
end

function action_local_status()
    local install_epoch = get_install_epoch()
    local install_local = epoch_to_local_string(install_epoch)

    json_resp({
        ok = true,
        app_version = get_app_version(),
        config = public_cfg(),
        install_epoch = install_epoch,
        install_time = install_local,
        tz_offset_min = get_tz_offset_minutes()
    })
end

function action_status()
    local cfg = get_cfg()
    local repo_input = normalize_repo(http.formvalue("repo") or cfg.github_repo)
    local app_version = get_app_version()

    -- Read and validate fetch_timeout from form; fall back to saved config
    local timeout_raw = trim(http.formvalue("fetch_timeout") or "")
    local fetch_timeout = tonumber(timeout_raw)
    if not fetch_timeout or fetch_timeout < 5 or fetch_timeout > 300 then
        fetch_timeout = tonumber(cfg.fetch_timeout) or DEFAULT_FETCH_TIMEOUT
    end
    fetch_timeout = math.floor(fetch_timeout)

    -- Persist the timeout only when it really changed, so that polling the page
    -- does not rewrite flash on every request.
    if tostring(fetch_timeout) ~= tostring(cfg.fetch_timeout or "") then
        set_cfg({ fetch_timeout = tostring(fetch_timeout) })
    end

    if repo_input == "" then
        json_resp({
            ok = false,
            msg = tr("GitHub repository cannot be empty"),
            app_version = app_version,
            config = public_cfg()
        })
        return
    end

    local install_epoch = get_install_epoch()
    local install_iso = epoch_to_iso_utc(install_epoch)
    local install_local = epoch_to_local_string(install_epoch)
    local force = to_bool(http.formvalue("force"))

    local latest, err, rel_info = fetch_latest_release(repo_input, fetch_timeout, cfg.github_token, cfg.cache_ttl, force)
    rel_info = rel_info or {}

    local rate_reset = tonumber(rel_info.rate_limit_reset) or 0

    local payload = {
        app_version = app_version,
        repo = repo_input,
        install_epoch = install_epoch,
        install_time = install_local,
        tz_offset_min = get_tz_offset_minutes(),
        fetch_timeout = fetch_timeout,
        config = public_cfg(),
        source = rel_info.source or "",
        cache_hit = rel_info.cache_hit and true or false,
        cache_age = rel_info.cache_age or 0,
        degraded = rel_info.degraded and true or false,
        stale = rel_info.stale and true or false,
        fallback_used = rel_info.fallback_used and true or false,
        problem = rel_info.problem or "",
        problem_msg = rel_info.problem_msg or "",
        rate_limit_reset = rate_reset,
        rate_limit_reset_local = (rate_reset > 0) and epoch_to_local_string(rate_reset) or ""
    }

    if not latest then
        payload.ok = false
        payload.msg = err or problem_message(nil, nil)
        json_resp(payload)
        return
    end

    latest.release_total_count = (latest.assets and #latest.assets) or 0

    local has_new = false
    if latest.published_at ~= "" and install_iso ~= "" then
        has_new = latest.published_at > install_iso
    end

    local msg
    if has_new then
        msg = tr("New firmware is available")
    else
        msg = tr("No firmware newer than current system was found")
    end

    if rel_info.degraded then
        if rel_info.source == "web" then
            msg = msg .. " - " .. tr("GitHub API is rate limited, release list loaded through the fallback channel")
        elseif rel_info.stale then
            msg = msg .. " - " .. tr("Network unavailable, showing the last successfully fetched release")
        end
    end

    payload.ok = true
    payload.msg = msg
    payload.has_new = has_new
    payload.latest = latest
    json_resp(payload)
end

function action_config()
    local repo = normalize_repo(http.formvalue("repo") or "")
    local keep_config = http.formvalue("keep_config")
    local fetch_timeout_raw = trim(http.formvalue("fetch_timeout") or "")
    local fetch_timeout = nil
    if fetch_timeout_raw ~= "" then
        local t = tonumber(fetch_timeout_raw)
        if t and t >= 5 and t <= 300 then
            fetch_timeout = tostring(math.floor(t))
        end
    end

    local filter_ext_enabled = http.formvalue("filter_ext_enabled")
    local valid_extensions = http.formvalue("valid_extensions")
    local cache_ttl = http.formvalue("cache_ttl")
    local search_keyword = http.formvalue("search_keyword")

    -- The token is never echoed back to the browser; "__UNCHANGED__" keeps it.
    local github_token = nil
    local token_field = http.formvalue("github_token")
    if token_field ~= nil and token_field ~= "__UNCHANGED__" then
        github_token = trim(token_field)
    end

    local has_basic = (http.formvalue("repo") ~= nil) or (keep_config ~= nil) or (http.formvalue("fetch_timeout") ~= nil)
    if has_basic and repo == "" then
        json_resp({
            ok = false,
            msg = tr("GitHub repository cannot be empty"),
            config = public_cfg()
        })
        return
    end

    set_cfg({
        repo = has_basic and repo or nil,
        keep_config = keep_config,
        fetch_timeout = fetch_timeout,
        cache_ttl = cache_ttl,
        github_token = github_token,
        search_keyword = search_keyword,
        filter_ext_enabled = filter_ext_enabled,
        valid_extensions = valid_extensions
    })

    json_resp({
        ok = true,
        config = public_cfg()
    })
end
function action_download()
    local repo = normalize_repo(http.formvalue("repo") or "")
    local selected_release = trim(http.formvalue("selected_release") or "")
    local keep_config = to_bool(http.formvalue("keep_config")) and "1" or "0"
    local cfg = get_cfg()
    local asset_url = trim(http.formvalue("asset_url") or "")
    local asset_name = trim(http.formvalue("asset_name") or "firmware.bin.gz")
    local asset_size = tonumber(trim(http.formvalue("asset_size") or "")) or 0
    local asset_digest = trim(http.formvalue("asset_digest") or "")
    if not asset_digest:match("^[a-f0-9]+$") then
        asset_digest = ""
    end

    local logs = {}

    if repo == "" then
        logs[#logs + 1] = tr("GitHub repository cannot be empty")
        json_resp({ ok = false, logs = logs })
        return
    end

    set_cfg({ repo = repo, selected_release = selected_release, keep_config = keep_config })

    if selected_release == "" then
        logs[#logs + 1] = tr("Please select firmware to upgrade")
        json_resp({ ok = false, logs = logs })
        return
    end

    if asset_url == "" then
        logs[#logs + 1] = tr("Please select a firmware asset")
        json_resp({ ok = false, logs = logs })
        return
    end

    if not asset_url:match("^https://") then
        logs[#logs + 1] = tr("Invalid firmware URL, only https is supported")
        json_resp({ ok = false, logs = logs })
        return
    end

    local clean_name = asset_name:gsub("[^%w%._%-]", "_")
    if clean_name == "" then
        clean_name = "firmware.bin.gz"
    end

    local fw_path = "/tmp/ghfu_" .. clean_name
    local progress_log = "/tmp/ghfu-download-progress.log"
    local raw_log = "/tmp/ghfu-download-raw.log"
    local download_timeout = math.floor(tonumber(cfg.fetch_timeout) or 15)
    if download_timeout < 120 then
        download_timeout = 120
    elseif download_timeout > 300 then
        download_timeout = 300
    end
    fs.unlink(progress_log)
    fs.unlink(raw_log)

    local shell_script = table.concat({
        "progress_log=", util.shellquote(progress_log), "\n",
        "raw_log=", util.shellquote(raw_log), "\n",
        "target=", util.shellquote(fw_path), "\n",
        "total=", tostring(math.max(0, math.floor(asset_size))), "\n",
        "timeout=", tostring(download_timeout), "\n",
        "url=", util.shellquote(asset_url), "\n",
        ": > \"$progress_log\"\n",
        ": > \"$raw_log\"\n",
        "(\n",
        "if command -v wget >/dev/null 2>&1; then\n",
        "    wget -T \"$timeout\" -O \"$target\" \"$url\" >\"$raw_log\" 2>&1\n",
        "    rc=$?\n",
        "else\n",
        "    echo \"wget is not installed\" >\"$raw_log\"\n",
        "    rc=127\n",
        "fi\n",
        "exit \"$rc\"\n",
        ") &\n",
        "dlpid=$!\n",
        "prev_size=0\n",
        "prev_ts=$(date +%s)\n",
        "last_pct=-1\n",
        "while kill -0 \"$dlpid\" 2>/dev/null; do\n",
        "    sleep 1\n",
        "    size=$(wc -c < \"$target\" 2>/dev/null)\n",
        "    [ -z \"$size\" ] && size=0\n",
        "    now=$(date +%s)\n",
        "    elapsed=$((now - prev_ts))\n",
        "    [ \"$elapsed\" -le 0 ] && elapsed=1\n",
        "    delta=$((size - prev_size))\n",
        "    rate=$((delta / elapsed))\n",
        "    if [ \"$total\" -gt 0 ]; then\n",
        "        pct=$((size * 100 / total))\n",
        "        [ \"$pct\" -gt 100 ] && pct=100\n",
        "        if [ \"$pct\" -ne \"$last_pct\" ]; then\n",
        "            echo \"PROGRESS|$pct|$size|$total|$rate\" >> \"$progress_log\"\n",
        "            last_pct=$pct\n",
        "        fi\n",
        "    else\n",
        "        echo \"PROGRESS|0|$size|0|$rate\" >> \"$progress_log\"\n",
        "    fi\n",
        "    prev_size=$size\n",
        "    prev_ts=$now\n",
        "done\n",
        "wait \"$dlpid\"\n",
        "rc=$?\n",
        "size=$(wc -c < \"$target\" 2>/dev/null)\n",
        "[ -z \"$size\" ] && size=0\n",
        "if [ \"$rc\" -eq 0 ] && [ -s \"$target\" ]; then\n",
        "    sha256=$(sha256sum \"$target\" 2>/dev/null | awk '{print $1}')\n",
        "    expected=", util.shellquote(asset_digest), "\n",
        "    if [ -n \"$expected\" ] && [ -n \"$sha256\" ]; then\n",
        "        if [ \"$sha256\" = \"$expected\" ]; then\n",
        "            echo \"SHA256OK|$sha256\" >> \"$progress_log\"\n",
        "            echo \"DONE|OK|$size|$total|$target\" >> \"$progress_log\"\n",
        "        else\n",
        "            echo \"SHA256FAIL|$sha256|$expected\" >> \"$progress_log\"\n",
        "            echo \"DONE|FAIL|$size|$total|$target\" >> \"$progress_log\"\n",
        "            rm -f \"$target\"\n",
        "        fi\n",
        "    else\n",
        "        echo \"DONE|OK|$size|$total|$target\" >> \"$progress_log\"\n",
        "    fi\n",
        "else\n",
        "    echo \"DONE|FAIL|$size|$total|$target\" >> \"$progress_log\"\n",
        "    if [ -s \"$raw_log\" ]; then\n",
        "        sed 's/^/ERR|/' \"$raw_log\" >> \"$progress_log\"\n",
        "    fi\n",
        "fi\n",
    })

    logs[#logs + 1] = tr("Downloading firmware: ") .. clean_name
    local start_cmd = "sh -c " .. util.shellquote("(" .. shell_script .. ") >/dev/null 2>&1 &")
    local rc = sys.call(start_cmd)
    if rc ~= 0 then
        logs[#logs + 1] = tr("Firmware download failed, please check network or GitHub repository")
        json_resp({ ok = false, logs = logs })
        return
    end

    json_resp({
        ok = true,
        started = true,
        logs = logs
    })
end

function action_download_status()
    local offset = tonumber(trim(http.formvalue("offset") or "0")) or 0
    if offset < 0 then
        offset = 0
    end

    local progress_log = "/tmp/ghfu-download-progress.log"
    local lines = read_lines(progress_log)
    local total_lines = #lines

    local done = false
    local download_ok = false
    local sha256_fail = false
    local fw_name = ""

    for _, line in ipairs(lines) do
        local status, _, _, target = line:match("^DONE|([A-Z]+)|(%d+)|(%d+)|(.+)$")
        if status then
            done = true
            download_ok = (status == "OK")
            local n = tostring(target or ""):match("/tmp/ghfu_(.+)$")
            if n and n ~= "" then
                fw_name = n
            end
        end
        if line:match("^SHA256FAIL|") then
            sha256_fail = true
        end
    end

    if sha256_fail then
        download_ok = false
    end

    local logs = {}
    local start_idx = offset + 1
    if start_idx < 1 then start_idx = 1 end

    for i = start_idx, total_lines do
        local line = lines[i]
        local pct, size, total, rate = line:match("^PROGRESS|(%d+)|(%d+)|(%d+)|(%-?%d+)$")
        if pct then
            local speed_text = human_bytes(rate) .. "/s"
            if tonumber(total) and tonumber(total) > 0 then
                logs[#logs + 1] = tr("Download progress: ") .. pct .. "% (" .. human_bytes(size) .. "/" .. human_bytes(total) .. "), " .. tr("Speed: ") .. speed_text
            else
                logs[#logs + 1] = tr("Download progress: ") .. human_bytes(size) .. ", " .. tr("Speed: ") .. speed_text
            end
        else
            local status2, done_size, done_total, target2 = line:match("^DONE|([A-Z]+)|(%d+)|(%d+)|(.+)$")
            if status2 then
                if status2 == "OK" then
                    if tonumber(done_total) and tonumber(done_total) > 0 then
                        logs[#logs + 1] = tr("Download finished: ") .. human_bytes(done_size) .. "/" .. human_bytes(done_total)
                    else
                        logs[#logs + 1] = tr("Download finished: ") .. human_bytes(done_size)
                    end

                    local name2 = tostring(target2 or ""):match("/tmp/ghfu_(.+)$")
                    if name2 and name2 ~= "" then
                        logs[#logs + 1] = name2 .. tr(" downloaded successfully")
                    end
                else
                    logs[#logs + 1] = tr("Firmware download failed, please check network or GitHub repository")
                end
            else
                local sha256ok_hash = line:match("^SHA256OK|([a-f0-9]+)$")
                if sha256ok_hash then
                    logs[#logs + 1] = tr("SHA256 verification passed: ") .. sha256ok_hash
                else
                    local comp, exp = line:match("^SHA256FAIL|([a-f0-9]+)|([a-f0-9]+)$")
                    if comp then
                        logs[#logs + 1] = tr("SHA256 verification failed, upgrade cancelled")
                        logs[#logs + 1] = tr("  Expected: ") .. exp
                        logs[#logs + 1] = tr("  Got:      ") .. comp
                    else
                        local err_line = line:match("^ERR|(.+)$")
                        if err_line and trim(err_line) ~= "" then
                            logs[#logs + 1] = err_line
                        end
                    end
                end
            end
        end
    end

    json_resp({
        ok = true,
        done = done,
        download_ok = download_ok,
        fw_name = fw_name,
        logs = logs,
        next_offset = total_lines
    })
end

function action_upgrade()
    local keep_config = to_bool(http.formvalue("keep_config")) and "1" or "0"
    local fw_name = trim(http.formvalue("fw_name") or "")

    local logs = {}

    -- Prevent path traversal: only allow safe filenames
    if fw_name == "" or not fw_name:match("^[%w%._%-]+$") then
        logs[#logs + 1] = tr("Invalid firmware file name")
        json_resp({ ok = false, logs = logs })
        return
    end

    local fw_path = "/tmp/ghfu_" .. fw_name
    if not fs.access(fw_path) then
        logs[#logs + 1] = tr("Firmware file not found, please download again")
        json_resp({ ok = false, logs = logs })
        return
    end

    local keep_flag = (keep_config == "1") and "" or "-n"
    local up_cmd = "/sbin/sysupgrade " .. keep_flag .. " " .. util.shellquote(fw_path)

    logs[#logs + 1] = tr("Starting system upgrade")
    logs[#logs + 1] = (keep_config == "1") and tr("Upgrade mode: keep configuration") or tr("Upgrade mode: do not keep configuration")

    local bg = string.format("(sleep 2; %s >/tmp/ghfu-upgrade.log 2>&1) &", up_cmd)
    sys.call(bg)

    json_resp({
        ok = true,
        logs = logs,
        rebooting = true
    })
end

function action_backup()
    local tmp = "/tmp/ghfu-backup.tar.gz"
    fs.unlink(tmp)
    local rc = sys.call("sysupgrade --create-backup " .. util.shellquote(tmp) .. " >/dev/null 2>&1")
    if rc ~= 0 or not fs.access(tmp) then
        http.status(500, "Internal Server Error")
        http.prepare_content("text/plain; charset=utf-8")
        http.write(tr("Backup failed"))
        return
    end
    local st = fs.stat(tmp)
    local hostname = trim(sys.exec("cat /proc/sys/kernel/hostname 2>/dev/null"))
    if hostname == "" then
        hostname = "OpenWrt"
    end
    hostname = hostname:gsub("[^%w%._%-]", "_")
    local fname = "backup-" .. hostname .. "-" .. os.date("%Y-%m-%d") .. ".tar.gz"
    http.header("Content-Disposition", 'attachment; filename="' .. fname .. '"')
    if st then
        http.header("Content-Length", tostring(st.size))
    end
    http.prepare_content("application/octet-stream")
    local f = io.open(tmp, "rb")
    if f then
        repeat
            local chunk = f:read(65536)
            if chunk then http.write(chunk) end
        until not chunk
        f:close()
        fs.unlink(tmp)
    end
end
