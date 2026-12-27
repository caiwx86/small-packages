'use strict';
'require view';
'require fs';
'require uci';
'require ui';

var CTL = '/usr/libexec/luci-app-netdata/netdata-ctl';

function firstLine(s) {
	return ((s || '').replace(/\r/g, '').split('\n')[0] || '').trim();
}

function parseStatus(out) {
	var st = {};

	(out || '').split(/\r?\n/).forEach(function(line) {
		var m = line.match(/^([a-z_]+)=(.*)$/);
		if (m)
			st[m[1]] = m[2];
	});

	return st;
}

function fetchStatus() {
	return L.resolveDefault(fs.exec(CTL, [ 'status' ]), {}).then(function(res) {
		return parseStatus(res && res.stdout ? res.stdout : '');
	});
}

function getOpt(name, dflt) {
	var v = uci.get_first('netdata', 'netdata', name);
	return (v == null || v === '') ? dflt : v;
}

function formatHost() {
	var host = window.location.hostname || '';

	if (host.indexOf(':') >= 0 && host.charAt(0) !== '[')
		host = '[' + host + ']';

	return host;
}

function buildUrl(st, port) {
	// Reverse-proxy mode: the iframe stays on the LuCI origin (/netdata/),
	// so an HTTPS LuCI page never requests insecure HTTP subresources.
	if (st.embed_proxy === '1')
		return (st.proxy_ready === '1' && port !== '0') ? '/netdata/' : null;

	if (st.ssl === '1')
		return 'https://' + formatHost() + ':' + port + '/';

	if (window.location.protocol === 'https:')
		return null;

	return 'http://' + formatHost() + ':' + port + '/';
}

function directUrl(st, port) {
	if (st.embed_proxy === '1' && st.proxy_ready === '1')
		return '/netdata/';

	return 'http://' + formatHost() + ':' + port + '/';
}

function isHttps() {
	return window.location.protocol === 'https:';
}

function connectionLabel(st) {
	if (st.embed_proxy === '1')
		return _('反代 HTTP');

	return st.ssl === '1' ? 'HTTPS' : 'HTTP';
}

function note(text, kind) {
	var cls = 'nd-note';

	if (kind)
		cls += ' ' + kind;

	return E('div', { 'class': cls }, text);
}

function actionButton(label, icon, fn, cls, title) {
	return E('button', {
		'class': 'nd-btn' + (cls ? ' ' + cls : ''),
		'title': title || label,
		'click': fn
	}, [ icon ? E('span', { 'aria-hidden': 'true' }, icon) : '', label ]);
}

return view.extend({
	status: null,
	_url: null,
	_sig: null,
	_root: null,
	_timer: null,
	_loadTimer: null,
	_retryTimer: null,
	_retryPending: false,
	_autoRetried: false,
	_failureHandled: false,
	_waitingVisible: false,
	_attempt: 0,

	load: function() {
		return Promise.all([
			uci.load('netdata'),
			fetchStatus()
		]).then(function(res) {
			var st = res[1] || {};
			var scheme = (window.location.protocol === 'https:') ? 'https' : 'http';
			var want = (scheme === 'https' && st.tls === '1');

			// 反向代理模式下 Netdata 保持 HTTP，由 nginx 在同源 /netdata/ 提供 HTTPS 内嵌。
			if (st.embed_proxy === '1') {
				if (st.proxy_ready === '1')
					return [ res[0], st ];

				return fs.exec(CTL, [ 'ensure', scheme ]).then(function(r) {
					var extra = parseStatus(r.stdout);
					Object.keys(extra).forEach(function(k) { st[k] = extra[k]; });
					return [ res[0], st ];
				}, function() {
					return [ res[0], st ];
				});
			}

			if (want === (st.ssl === '1'))
				return [ res[0], st ];

			// 跟随 LuCI 访问协议：https 页面开启 netdata 原生 TLS，
			// http 页面关闭，仪表板才能以 http 内嵌。
			return fs.exec(CTL, [ 'ensure', scheme ]).then(function(r) {
				var extra = parseStatus(r.stdout);
				Object.keys(extra).forEach(function(k) { st[k] = extra[k]; });
				return [ res[0], st ];
			}, function() {
				return [ res[0], st ];
			});
		});
	},

	render: function(res) {
		var view = this;
		var st = res[1] || {};

		this.status = st;

		clearTimeout(this._loadTimer);
		clearTimeout(this._retryTimer);
		this._loadTimer = null;
		this._retryTimer = null;
		this._retryPending = false;
		this._autoRetried = false;
		this._failureHandled = false;
		this._waitingVisible = false;
		this._attempt = 0;

		var known = (typeof st.running !== 'undefined');
		var running = known && st.running === '1';
		var port = st.port || getOpt('port', '19999');
		var url = (port === '0') ? null : buildUrl(st, port);

		this._url = url;
		this._sig = (running ? '1' : '0') + '|' + (st.ssl || '0') + '|' + port +
			'|' + (st.embed_proxy || '0') + '|' + (st.proxy_ready || '0');

		var httpsNote = E([]);

		if (st.embed_proxy === '1' && st.proxy_ready !== '1')
			httpsNote = note(_('反向代理未就绪：%s').format(st.proxy_error || _('请检查 nginx 配置。')), 'error');
		else if (st.embed_proxy === '1' && st.proxy_error)
			httpsNote = note(_('反向代理提示：%s').format(st.proxy_error), 'error');
		else if (running && st.ssl === '1' && st.tls !== '1')
			httpsNote = note(_('检测到 HTTPS 配置，但当前 Netdata 构建可能不支持 TLS。'), 'error');

		var actions = [];

		if (running && url) {
			actions.push(E('a', {
				'class': 'nd-btn primary',
				'href': url,
				'target': '_blank',
				'rel': 'noopener'
			}, [ E('span', { 'aria-hidden': 'true' }, '↗'), _('打开仪表板') ]));

			actions.push(actionButton(_('刷新'), '↻', ui.createHandlerFn(this, 'reloadFrame')));
			actions.push(actionButton(_('全屏'), '⛶', ui.createHandlerFn(this, 'toggleFullscreen')));
			actions.push(actionButton(_('重启'), '⟳', ui.createHandlerFn(this, 'restartNetdata')));
			actions.push(actionButton(_('停止'), '■', ui.createHandlerFn(this, 'stopNetdata'), 'danger'));
		}
		else if (running && !url) {
			if (st.embed_proxy === '1') {
				actions.push(actionButton(_('重新检测代理'), '↻', ui.createHandlerFn(this, 'syncProxy'), 'primary'));
				actions.push(E('a', {
					'class': 'nd-btn',
					'href': L.url('admin/status/netdata/config')
				}, [ E('span', { 'aria-hidden': 'true' }, '⚙'), _('设置') ]));
			}
			else {
				actions.push(actionButton(_('启用 HTTPS'), '🔒', ui.createHandlerFn(this, 'enableHttps'), 'primary'));
				actions.push(E('a', {
					'class': 'nd-btn',
					'href': directUrl(st, port),
					'target': '_blank',
					'rel': 'noopener'
				}, [ E('span', { 'aria-hidden': 'true' }, '↗'), _('新窗口打开') ]));
				actions.push(actionButton(_('重启'), '⟳', ui.createHandlerFn(this, 'restartNetdata')));
				actions.push(actionButton(_('停止'), '■', ui.createHandlerFn(this, 'stopNetdata'), 'danger'));
			}
		}
		else if (known) {
			actions.push(actionButton(_('启动 Netdata'), '▶', ui.createHandlerFn(this, 'startNetdata'), 'primary'));
		}
		else {
			actions.push(actionButton(_('重试'), '↻', ui.createHandlerFn(this, 'reloadPage')));
		}

		actions.push(E('a', {
			'class': 'nd-btn',
			'href': L.url('admin/status/netdata/config')
		}, [ E('span', { 'aria-hidden': 'true' }, '⚙'), _('设置') ]));

		var pill = E('span', {
			'id': 'nd-pill',
			'class': 'nd-pill ' + (running ? 'running' : 'stopped')
		}, [
			E('span', { 'class': 'nd-dot' }),
			E('span', { 'id': 'nd-pill-text' }, running ? _('运行中') : (known ? _('已停止') : _('未知')))
		]);

		var meta = E('div', { 'class': 'nd-meta' }, [
			chip(_('端口'), port, 'nd-chip-port'),
			chip(_('PID'), running ? (st.pid || '-') : '-', 'nd-chip-pid'),
			chip(_('版本'), st.version || '-', 'nd-chip-version'),
			chip(_('连接'), connectionLabel(st), 'nd-chip-tls'),
			chip(_('监听'), st.bind || '-', 'nd-chip-bind'),
			chip(_('开机自启'), st.enabled === '1' ? _('是') : _('否'), 'nd-chip-enabled'),
			chip(_('内存档位'), memTierLabel(st.mem_tier), 'nd-chip-mem')
		]);

		var infoCollapsed = false;
		try {
			infoCollapsed = window.sessionStorage.getItem('nd-info-collapsed') === '1';
		}
		catch (e) {}

		var infoToggle = E('button', {
			'class': 'nd-info-toggle',
			'id': 'nd-info-toggle',
			'title': infoCollapsed ? _('展开信息面板') : _('收起信息面板'),
			'click': ui.createHandlerFn(this, 'toggleInfo')
		}, infoCollapsed ? '▸' : '▾');

		var hero = E('div', { 'class': 'nd-hero' + (infoCollapsed ? ' collapsed' : '') }, [
			E('div', { 'class': 'nd-head' }, [
				E('div', {}, [
					E('div', { 'class': 'nd-title' }, [
						E('span', { 'class': 'nd-logo' }, 'N'),
						E('span', {}, 'Netdata'),
						pill,
						infoToggle
					]),
					E('p', { 'class': 'nd-sub' }, _('实时性能监控 · 数据每秒更新'))
				]),
				E('div', { 'class': 'nd-actions' }, actions)
			]),
			meta
		]);

		var body;
		var selfSigned = (st.ssl === '1' && st.cert_selfsigned === '1');
		var forceEmbed = false;

		try {
			forceEmbed = window.sessionStorage.getItem('nd-force-embed') === '1';
		}
		catch (e) {}

		if (running && url && !(selfSigned && !forceEmbed)) {
			var frame = E('iframe', {
				'id': 'nd-frame',
				'class': 'nd-frame',
				'title': 'Netdata',
				'src': url,
				'style': 'height:70vh; min-height:360px',
				'loading': 'eager',
				'referrerpolicy': 'same-origin'
			});

			var loading = E('div', { 'id': 'nd-loading', 'class': 'nd-loading' }, [
				E('span', { 'class': 'nd-spinner' }),
				E('span', { 'id': 'nd-loading-text' }, _('正在加载 Netdata 仪表板…'))
			]);

			var slowNote = E('div', {
				'id': 'nd-load-slow',
				'class': 'nd-load-slow',
				'style': 'display:none'
			}, [
				E('span', { 'id': 'nd-slow-text' }, _('仪表板加载较慢或已被浏览器拦截。')),
				actionButton(_('重试'), '↻', ui.createHandlerFn(this, 'reloadFrame')),
				E('a', {
					'class': 'nd-btn',
					'href': url,
					'target': '_blank',
					'rel': 'noopener'
				}, [ E('span', { 'aria-hidden': 'true' }, '↗'), _('新窗口打开') ])
			]);

			body = E('div', { 'class': 'nd-body' }, [
				E('div', { 'class': 'nd-frame-wrap', 'id': 'nd-frame-wrap' }, [ frame, loading ]),
				slowNote
			]);

			// Bind before insertion: the local /netdata/ reverse proxy can
			// finish in <30ms, and a late listener would miss the load event
			// and leave the spinner up forever.
			frame.addEventListener('load', function() {
				onFrameLoad(view, frame);
			});
			frame.addEventListener('error', function() {
				handleFrameFailure(view);
			});

			// Same-origin probe for the "already loaded" race; cross-origin
			// access throws and is intentionally ignored.
			setTimeout(function() {
				try {
					if (frame.contentDocument && frame.contentDocument.readyState === 'complete')
						onFrameLoad(view, frame);
				}
				catch (e) {}
				fitFrame(frame);
			}, 30);

			armLoadTimeout(view);
		}
		else if (running && url) {
			body = selfSignedState(this, st, url, port);
		}
		else {
			body = emptyState(this, st, known, running, url, port);
		}

		var root = E('div', { 'class': 'nd' }, [
			E('link', {
				'rel': 'stylesheet',
				'href': L.resource('netdata/ui.css')
			}),
			hero,
			httpsNote,
			body
		]);

		this._root = root;

		if (this._timer)
			clearInterval(this._timer);

		this._timer = setInterval(function() {
			if (!view._root || !document.body.contains(view._root)) {
				clearInterval(view._timer);
				view._timer = null;
				return;
			}
			if (document.hidden)
				return;
			view.refresh();
		}, 15000);

		return root;
	},

	reloadPage: function() {
		window.location.reload();
	},

	refresh: function() {
		var view = this;

		return fetchStatus().then(function(st) {
			var running = st.running === '1';
			var port = st.port || getOpt('port', '19999');
			var sig = (running ? '1' : '0') + '|' + (st.ssl || '0') + '|' + port +
				'|' + (st.embed_proxy || '0') + '|' + (st.proxy_ready || '0');

			if (sig !== view._sig && view._root && document.body.contains(view._root)) {
				window.location.reload();
				return;
			}

			view.status = st;
			updateStatusDom(st, running);
		});
	},

	startNetdata: function() {
		return fs.exec(CTL, [ 'start' ]).then(function(res) {
			var msg = firstLine(res.stdout) || firstLine(res.stderr) || _('完成。');
			ui.addNotification(null, E('p', msg), res.code === 0 ? 'info' : 'error');

			if (res.code === 0)
				setTimeout(function() { window.location.reload(); }, 700);
		}).catch(function(e) {
			ui.addNotification(null, E('p', e.message), 'error');
		});
	},

	stopNetdata: function() {
		return fs.exec(CTL, [ 'stop' ]).then(function(res) {
			var msg = firstLine(res.stdout) || firstLine(res.stderr) || _('完成。');
			ui.addNotification(null, E('p', msg), res.code === 0 ? 'info' : 'error');

			if (res.code === 0)
				setTimeout(function() { window.location.reload(); }, 300);
		}).catch(function(e) {
			ui.addNotification(null, E('p', e.message), 'error');
		});
	},

	restartNetdata: function() {
		var view = this;

		return fs.exec(CTL, [ 'restart' ]).then(function(res) {
			var msg = firstLine(res.stdout) || firstLine(res.stderr) || _('完成。');
			ui.addNotification(null, E('p', msg), res.code === 0 ? 'info' : 'error');

			if (res.code === 0 && view._url) {
				view._autoRetried = false;
				setTimeout(function() { reloadFrameUrl(view); }, 600);
			}
		}).catch(function(e) {
			ui.addNotification(null, E('p', e.message), 'error');
		});
	},

	forceEmbed: function() {
		try {
			window.sessionStorage.setItem('nd-force-embed', '1');
		}
		catch (e) {}

		window.location.reload();
	},

	syncProxy: function() {
		return fs.exec(CTL, [ 'ensure', 'https' ]).then(function(res) {
			var st = parseStatus(res.stdout);
			var ok = st.proxy_ready === '1';
			var msg = ok ? _('反向代理已就绪，正在重新加载…')
				: (st.proxy_error ? _('反向代理未就绪：%s').format(st.proxy_error)
				                  : _('反向代理未就绪，请检查 nginx 配置。'));

			ui.addNotification(null, E('p', msg), ok ? 'info' : 'error');

			if (ok)
				setTimeout(function() { window.location.reload(); }, 700);
		}).catch(function(e) {
			ui.addNotification(null, E('p', e.message), 'error');
		});
	},

	enableHttps: function() {
		return fs.exec(CTL, [ 'ensure', 'https' ]).then(function(res) {
			var st = parseStatus(res.stdout);
			var msg = st.ssl === '1' ? _('HTTPS 已启用，正在重新加载…') : _('无法启用 HTTPS，请检查 netdata-ssl 与证书。');
			ui.addNotification(null, E('p', msg), st.ssl === '1' ? 'info' : 'error');

			if (st.ssl === '1')
				setTimeout(function() { window.location.reload(); }, 900);
		}).catch(function(e) {
			ui.addNotification(null, E('p', e.message), 'error');
		});
	},

	reloadFrame: function() {
		this._autoRetried = false;
		reloadFrameUrl(this);
		return this.refresh();
	},

	toggleInfo: function() {
		var hero = document.querySelector('.nd-hero');

		if (!hero)
			return;

		var collapsed = hero.classList.toggle('collapsed');
		var btn = document.getElementById('nd-info-toggle');

		if (btn) {
			btn.textContent = collapsed ? '▸' : '▾';
			btn.title = collapsed ? _('展开信息面板') : _('收起信息面板');
		}

		try {
			window.sessionStorage.setItem('nd-info-collapsed', collapsed ? '1' : '0');
		}
		catch (e) {}

		var iframe = document.getElementById('nd-frame');
		if (iframe)
			setTimeout(function() { fitFrame(iframe); }, 30);
	},

	toggleFullscreen: function() {
		var wrap = document.getElementById('nd-frame-wrap');

		if (!wrap)
			return;

		if (document.fullscreenElement) {
			if (document.exitFullscreen)
				document.exitFullscreen();
		}
		else if (wrap.requestFullscreen) {
			wrap.requestFullscreen();
		}
	}
});

function chip(label, value, id) {
	return E('span', { 'class': 'nd-chip', 'id': id }, [
		label + ' ',
		E('b', {}, value)
	]);
}

function memTierLabel(tier) {
	switch (tier) {
		case 'tiny': return '≤64MB';
		case 'small': return '≤128MB';
		case 'medium': return '≤256MB';
		default: return _('标准');
	}
}

function showLoading() {
	var el = document.getElementById('nd-loading');
	if (el)
		el.style.display = '';
}

function hideLoading() {
	var el = document.getElementById('nd-loading');
	if (el)
		el.style.display = 'none';
}

function showSlowNote() {
	var el = document.getElementById('nd-load-slow');
	if (el)
		el.style.display = '';
}

function hideSlowNote() {
	var el = document.getElementById('nd-load-slow');
	if (el)
		el.style.display = 'none';
}

function setLoadText(text) {
	var el = document.getElementById('nd-loading-text');
	if (el)
		el.textContent = text;
}

function setSlowText(text) {
	var el = document.getElementById('nd-slow-text');
	if (el)
		el.textContent = text;
}

function proxyIsReady(view) {
	var st = view.status || {};
	return st.embed_proxy === '1' && st.proxy_ready === '1';
}

// An nginx 404/502/504 error page still fires the iframe "load" event, so
// the spinner would disappear and the user would only see a bare error page.
// Detect it through the document title to treat it as a handshake failure.
function frameErrorTitle(frame) {
	try {
		var doc = frame.contentDocument;
		if (!doc)
			return null;

		var title = (doc.title || '').trim();
		if (/^(40\d|502|503|504)\b|Bad Gateway|Service Unavailable|Gateway Time-?out|Not Found|Internal Server Error/i.test(title))
			return title;
	}
	catch (e) {}
	return null;
}

function onFrameLoad(view, frame) {
	if (proxyIsReady(view) && frameErrorTitle(frame)) {
		handleFrameFailure(view);
		return;
	}

	settleFrameLoad(view, frame);
}

function armLoadTimeout(view) {
	clearTimeout(view._loadTimer);
	view._loadTimer = setTimeout(function() {
		view._loadTimer = null;
		handleFrameFailure(view);
	}, 12000);
}

function settleFrameLoad(view, frame) {
	clearTimeout(view._loadTimer);
	clearTimeout(view._retryTimer);
	view._loadTimer = null;
	view._retryTimer = null;
	view._retryPending = false;
	hideLoading();
	hideSlowNote();
	fitFrame(frame);
}

// Auto-retry the dashboard once when the reverse proxy is ready but the
// iframe handshake failed: one ensure call re-syncs the nginx location and
// backend probe, then the iframe is reloaded. Any failure afterwards falls
// back to the manual Retry / Open-in-new-window note, so rpcd is never
// polled in a loop while the backend is really down.
function handleFrameFailure(view) {
	clearTimeout(view._loadTimer);
	view._loadTimer = null;

	if (!document.getElementById('nd-frame') || view._retryPending || view._failureHandled)
		return;

	if (document.hidden) {
		// Hidden tabs throttle iframe loads; wait until the page is visible
		// again instead of spending the single retry while nobody can see it.
		if (view._waitingVisible)
			return;

		view._waitingVisible = true;
		hideSlowNote();
		showLoading();
		var onVisible = function() {
			document.removeEventListener('visibilitychange', onVisible);
			view._waitingVisible = false;

			if (document.hidden || !document.getElementById('nd-frame'))
				return;

			var frame = document.getElementById('nd-frame');
			var complete = false;

			try {
				complete = !!(frame && frame.contentDocument &&
					frame.contentDocument.readyState === 'complete');
			}
			catch (e) {}

			if (complete) {
				onFrameLoad(view, frame);
				return;
			}

			if (!view._failureHandled && !view._retryPending)
				armLoadTimeout(view);
		};
		document.addEventListener('visibilitychange', onVisible);
		return;
	}

	var st = view.status || {};
	if (st.embed_proxy !== '1' || view._autoRetried) {
		view._failureHandled = true;
		showFrameFailure(view, st);
		return;
	}

	// Consume the single retry up front so a failing ensure cannot loop.
	view._failureHandled = true;
	view._retryPending = true;
	view._autoRetried = true;

	var attempt = view._attempt;
	if (st.proxy_ready === '1')
		setLoadText(_('反向代理已就绪，正在自动重试一次…'));
	showLoading();
	hideSlowNote();

	// Watchdog: if rpcd hangs, fall back to the manual note instead of
	// leaving the spinner up forever.
	clearTimeout(view._retryTimer);
	view._retryTimer = setTimeout(function() {
		view._retryTimer = null;
		if (view._attempt === attempt && view._retryPending)
			showFrameFailure(view, view.status || {});
	}, 6000);

	fs.exec(CTL, [ 'ensure', 'https' ]).then(function(res) {
		clearTimeout(view._retryTimer);
		view._retryTimer = null;

		if (view._attempt !== attempt || !view._retryPending)
			return;

		var fresh = parseStatus(res && res.stdout ? res.stdout : '');
		if (Object.keys(fresh).length)
			view.status = fresh;

		if (fresh.proxy_ready === '1' && !fresh.proxy_error)
			autoReloadFrame(view);
		else
			showFrameFailure(view, fresh);
	}, function() {
		clearTimeout(view._retryTimer);
		view._retryTimer = null;

		if (view._attempt !== attempt || !view._retryPending)
			return;
		showFrameFailure(view, view.status || {});
	});
}

function autoReloadFrame(view) {
	clearTimeout(view._retryTimer);
	view._retryTimer = setTimeout(function() {
		view._retryTimer = null;
		view._retryPending = false;
		if (!document.getElementById('nd-frame'))
			return;
		reloadFrameUrl(view);
	}, 500);
}

function showFrameFailure(view, st) {
	view._retryPending = false;
	clearTimeout(view._retryTimer);
	view._retryTimer = null;
	hideLoading();
	setSlowText(st.embed_proxy === '1' && st.proxy_ready === '1' && view._autoRetried
		? _('已自动重试一次，仪表板仍加载较慢或已被浏览器拦截。')
		: _('仪表板加载较慢或已被浏览器拦截。'));
	showSlowNote();
}

function reloadFrameUrl(view) {
	var frame = document.getElementById('nd-frame');

	if (!frame || !view._url)
		return;

	view._attempt = (view._attempt || 0) + 1;
	view._failureHandled = false;
	view._waitingVisible = false;
	clearTimeout(view._retryTimer);
	view._retryTimer = null;
	view._retryPending = false;
	setLoadText(_('正在加载 Netdata 仪表板…'));
	showLoading();
	hideSlowNote();
	armLoadTimeout(view);
	frame.src = view._url + (view._url.indexOf('?') >= 0 ? '&' : '?') + '_=' + Date.now();
}

function setChip(id, label, value) {
	var el = document.getElementById(id);

	if (!el)
		return;

	var b = el.querySelector('b');

	if (!b) {
		el.textContent = label + ' ' + value;
		return;
	}

	if (el.firstChild)
		el.firstChild.nodeValue = label + ' ';
	else
		el.insertBefore(document.createTextNode(label + ' '), b);

	b.textContent = value;
}

function updateStatusDom(st, running) {
	var pill = document.getElementById('nd-pill');
	var pillText = document.getElementById('nd-pill-text');

	if (pill)
		pill.className = 'nd-pill ' + (running ? 'running' : 'stopped');
	if (pillText)
		pillText.textContent = running ? _('运行中') : _('已停止');

	setChip('nd-chip-port', _('端口'), st.port || '-');
	setChip('nd-chip-pid', _('PID'), running ? (st.pid || '-') : '-');
	setChip('nd-chip-version', _('版本'), st.version || '-');
	setChip('nd-chip-tls', _('连接'), connectionLabel(st));
	setChip('nd-chip-bind', _('监听'), st.bind || '-');
	setChip('nd-chip-enabled', _('开机自启'), st.enabled === '1' ? _('是') : _('否'));
	setChip('nd-chip-mem', _('内存档位'), memTierLabel(st.mem_tier));
}

function selfSignedState(view, st, url, port) {
	var cn = st.cert_cn || st.cert || _('未知');

	return E('div', { 'class': 'nd-body' }, [
		E('div', { 'class': 'nd-empty' }, [
			E('div', { 'class': 'nd-empty-icon' }, '🔐'),
			E('h4', {}, _('自签名证书，浏览器会阻止内嵌仪表板')),
			E('p', {}, _('Netdata 已启用 HTTPS，但证书是自签名证书（%s）。浏览器通常不允许在页面内加载自签名证书的页面，请点“新窗口打开”并在浏览器中信任一次，或为路由器配置受信任的证书。').format(cn)),
			E('div', { 'class': 'nd-actions' }, [
				E('a', {
					'class': 'nd-btn primary',
					'href': url,
					'target': '_blank',
					'rel': 'noopener'
				}, [ E('span', { 'aria-hidden': 'true' }, '↗'), _('新窗口打开') ]),
				actionButton(_('仍要尝试内嵌'), '▣', ui.createHandlerFn(view, 'forceEmbed'))
			])
		])
	]);
}

function emptyState(view, st, known, running, url, port) {
	var icon = '⏸';
	var title = _('Netdata 未运行');
	var text = _('启动服务后即可在此查看实时性能监控。');
	var actions = [];

	if (!known) {
		icon = '⚠';
		title = _('无法获取服务状态');
		text = _('请确认 rpcd 正常运行，并已安装 netdata-ssl 软件包。');
		actions.push(actionButton(_('重试'), '↻', ui.createHandlerFn(view, 'reloadPage'), 'primary'));
	}
	else if (running && !url) {
		if (st.embed_proxy === '1') {
			icon = '⚠';
			title = _('反向代理未就绪');
			text = _('Netdata 保持 HTTP，需由 nginx 在同源 HTTPS 页面下提供 /netdata/ 反代。') +
				(st.proxy_error ? ' ' + _('原因：%s').format(st.proxy_error) : '');
			actions.push(actionButton(_('重新检测代理'), '↻', ui.createHandlerFn(view, 'syncProxy'), 'primary'));
			actions.push(E('a', {
				'class': 'nd-btn',
				'href': L.url('admin/status/netdata/config')
			}, [ E('span', { 'aria-hidden': 'true' }, '⚙'), _('设置') ]));
			return E('div', { 'class': 'nd-body' }, [
				E('div', { 'class': 'nd-empty' }, [
					E('div', { 'class': 'nd-empty-icon' }, icon),
					E('h4', {}, title),
					E('p', {}, text),
					E('div', { 'class': 'nd-actions' }, actions)
				])
			]);
		}

		icon = '🔒';
		title = _('HTTPS 下无法内嵌仪表板');

		if (st.tls === '1') {
			text = _('点击“启用 HTTPS”将复用 LuCI 证书并重启 Netdata，随后仪表板会以加密连接显示在下方。');

			if (st.tls_error)
				text += ' ' + _('上次启用失败：%s').format(st.tls_error);

			actions.push(actionButton(_('启用 HTTPS'), '🔒', ui.createHandlerFn(view, 'enableHttps'), 'primary'));
		}
		else {
			text = _('当前 Netdata 构建不支持原生 TLS。请安装 netdata-ssl，或改用 HTTP 访问 LuCI。');
		}

		actions.push(E('a', {
			'class': 'nd-btn',
			'href': directUrl(st, port),
			'target': '_blank',
			'rel': 'noopener'
		}, [ E('span', { 'aria-hidden': 'true' }, '↗'), _('新窗口打开') ]));
	}
	else {
		actions.push(actionButton(_('启动 Netdata'), '▶', ui.createHandlerFn(view, 'startNetdata'), 'primary'));
		actions.push(E('a', {
			'class': 'nd-btn',
			'href': L.url('admin/status/netdata/config')
		}, [ E('span', { 'aria-hidden': 'true' }, '⚙'), _('设置') ]));
	}

	return E('div', { 'class': 'nd-body' }, [
		E('div', { 'class': 'nd-empty' }, [
			E('div', { 'class': 'nd-empty-icon' }, icon),
			E('h4', {}, title),
			E('p', {}, text),
			E('div', { 'class': 'nd-actions' }, actions)
		])
	]);
}

function fitFrame(iframe) {
	if (!iframe)
		return;

	var wrap = document.getElementById('nd-frame-wrap');

	if (wrap && document.fullscreenElement)
		return;

	var rect = iframe.getBoundingClientRect();
	var height = Math.max(360, window.innerHeight - rect.top - 10);

	iframe.style.height = height + 'px';
}

document.addEventListener('fullscreenchange', function() {
	var iframe = document.getElementById('nd-frame');
	if (iframe)
		setTimeout(function() { fitFrame(iframe); }, 50);
});

window.addEventListener('resize', function() {
	var iframe = document.getElementById('nd-frame');
	if (iframe)
		fitFrame(iframe);
});
