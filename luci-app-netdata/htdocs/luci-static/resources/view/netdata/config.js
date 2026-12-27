'use strict';
'require view';
'require fs';
'require uci';
'require ui';
'require form';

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

function isHttps() {
	return window.location.protocol === 'https:';
}

function formatHost() {
	var host = window.location.hostname || '';

	if (host.indexOf(':') >= 0 && host.charAt(0) !== '[')
		host = '[' + host + ']';

	return host;
}

function buildUrl(st, port) {
	if (st.embed_proxy === '1')
		return (st.proxy_ready === '1' && port !== '0') ? '/netdata/' : null;

	if (st.ssl === '1')
		return 'https://' + formatHost() + ':' + port + '/';

	if (isHttps())
		return null;

	return 'http://' + formatHost() + ':' + port + '/';
}

function connectionLabel(st) {
	if (st.embed_proxy === '1')
		return _('反代 HTTP');

	return st.ssl === '1' ? 'HTTPS' : 'HTTP';
}

function chip(label, value, id) {
	return E('span', { 'class': 'nd-chip', 'id': id }, [
		label + ' ',
		E('b', {}, value)
	]);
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

return view.extend({
	status: null,
	_url: null,

	load: function() {
		return Promise.all([
			uci.load('netdata'),
			fetchStatus()
		]).then(function(res) {
			var st = res[1] || {};
			var scheme = (window.location.protocol === 'https:') ? 'https' : 'http';
			var want = (scheme === 'https' && st.tls === '1');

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

		var running = st.running === '1';
		var port = st.port || uci.get_first('netdata', 'netdata', 'port') || '19999';
		var url = (port === '0') ? null : buildUrl(st, port);

		this._url = url;

		var actions = [];

		actions.push(E('a', {
			'id': 'nd-open',
			'class': 'nd-btn primary',
			'href': url || '#',
			'target': '_blank',
			'rel': 'noopener',
			'style': url ? '' : 'display:none'
		}, [ E('span', { 'aria-hidden': 'true' }, '↗'), _('打开仪表板') ]));

		actions.push(E('button', {
			'class': 'nd-btn',
			'title': _('刷新状态'),
			'click': ui.createHandlerFn(this, 'refreshStatus')
		}, [ E('span', { 'aria-hidden': 'true' }, '↻'), _('刷新') ]));

		var hero = E('div', { 'class': 'nd-hero' }, [
			E('div', { 'class': 'nd-head' }, [
				E('div', {}, [
					E('div', { 'class': 'nd-title' }, [
						E('span', { 'class': 'nd-logo' }, 'N'),
						E('span', {}, 'Netdata'),
						E('span', {
							'id': 'nd-pill',
							'class': 'nd-pill ' + (running ? 'running' : 'stopped')
						}, [
							E('span', { 'class': 'nd-dot' }),
							E('span', { 'id': 'nd-pill-text' }, running ? _('运行中') : _('已停止'))
						])
					]),
					E('p', { 'class': 'nd-sub' }, _('基础设置 · 保持简洁，其余参数在高级配置中调整'))
				]),
				E('div', { 'class': 'nd-actions' }, actions)
			]),
			E('div', { 'class': 'nd-meta' }, [
				chip(_('端口'), port, 'nd-chip-port'),
				chip(_('PID'), running ? (st.pid || '-') : '-', 'nd-chip-pid'),
				chip(_('版本'), st.version || '-', 'nd-chip-version'),
				chip(_('连接'), connectionLabel(st), 'nd-chip-tls'),
				chip(_('开机自启'), st.enabled === '1' ? _('是') : _('否'), 'nd-chip-enabled')
			])
		]);

		var m = new form.Map('netdata', _('Netdata 设置'),
			_('基础连接与常用采集参数都在这里配置；保存并应用后端口、监听地址、HTTPS 策略和功能设置会立即生效。'));

		var s = m.section(form.TypedSection, 'netdata', _('基础设置'));
		s.anonymous = true;
		s.addremove = false;

		var o = s.option(form.Flag, 'enabled', _('启用 Netdata'));
		o.rmempty = false;
		o.default = '1';
		o.description = _('取消勾选并应用会停止服务；勾选并应用会启动服务并设置开机自启。');

		o = s.option(form.Value, 'port', _('服务端口'));
		o.datatype = 'port';
		o.placeholder = '19999';
		o.default = '19999';
		o.rmempty = false;
		o.description = _('HTTP 与 HTTPS 共用此端口。修改后保存并应用会自动重启 Netdata。');

		o = s.option(form.ListValue, 'bind', _('监听地址'));
		o.default = '*';
		o.rmempty = false;
		o.value('*', _('所有接口（局域网内可访问）'));
		o.value('127.0.0.1', _('仅本机（只能从路由器访问）'));

		var currentBind = uci.get_first('netdata', 'netdata', 'bind');
		if (currentBind && currentBind !== '*' && currentBind !== '127.0.0.1')
			o.value(currentBind, currentBind + ' ' + _('（当前自定义值）'));

		o.description = _('Netdata 本身的访问控制仍然生效；如需从外网访问，请另行配置防火墙。');

		o = s.option(form.Flag, 'embed_proxy', _('HTTPS 下通过 nginx 反代内嵌'));
		o.default = '0';
		o.rmempty = false;
		o.description = _('开启后 Netdata 保持 HTTP，由 nginx 在同源 HTTPS 页面下提供 /netdata/ 反向代理，避免浏览器拦截混合内容。需使用 nginx 作为 LuCI 前端，并在 server 中包含 /etc/nginx/conf.d/*.locations。建议将监听地址设为仅本机。');

		var feat = m.section(form.TypedSection, 'netdata', _('功能设置'));
		feat.anonymous = true;
		feat.addremove = false;
		feat.description = _('这些选项写入 /etc/netdata/netdata.conf，保存并应用后自动重启 Netdata；其余参数仍可在“高级”页直接编辑。');

		o = feat.option(form.Value, 'update_every', _('数据采集间隔（秒）'));
		o.datatype = 'range(1,60)';
		o.default = '2';
		o.rmempty = false;
		o.description = _('越小越实时，CPU 占用也越高。');

		o = feat.option(form.ListValue, 'memory_mode', _('历史数据存储方式'));
		o.value('ram', _('ram（仅内存，重启后清空）'));
		o.value('save', _('save（内存 + 定期写入磁盘）'));
		o.value('map', _('map（内存映射文件）'));
		o.default = 'ram';
		o.rmempty = false;
		o.description = _('本版 Netdata 编译时未启用 dbengine，因此没有 dbengine 选项。');

		o = feat.option(form.Value, 'history', _('历史数据保留时长（秒）'));
		o.datatype = 'uinteger';
		o.placeholder = '3600';
		o.default = '3600';
		o.rmempty = false;
		o.description = _('ram 模式下设置过大会占用较多内存。');

		o = feat.option(form.Flag, 'plugin_cgroups', _('cgroups 采集'));
		o.default = '0';
		o.rmempty = false;
		o.description = _('容器/服务级资源统计，路由器上通常关闭。');

		o = feat.option(form.Flag, 'plugin_apps', _('进程采集（apps.plugin）'));
		o.default = '0';
		o.rmempty = false;
		o.description = _('按进程统计 CPU/内存，开销略高。');

		o = feat.option(form.Flag, 'plugin_chartsd', _('charts.d 采集'));
		o.default = '1';
		o.rmempty = false;

		o = feat.option(form.Flag, 'plugin_pythond', _('python.d 采集'));
		o.default = '0';
		o.rmempty = false;
		o.description = _('需要另外安装 python3 及对应模块。');

		o = feat.option(form.Flag, 'plugin_noded', _('node.d 采集'));
		o.default = '0';
		o.rmempty = false;

		o = feat.option(form.Flag, 'plugin_fping', _('fping 采集'));
		o.default = '0';
		o.rmempty = false;
		o.description = _('需要另外安装 fping。');

		o = feat.option(form.Flag, 'lowmem_auto', _('低内存自动保护'));
		o.default = '1';
		o.rmempty = false;
		o.description = _('设备内存小于 256MB 时自动限制历史时长、采集间隔与 charts.d 采集，避免 OOM；关闭后完全按下方参数应用。');

		var tlsNote = E('div', { 'id': 'nd-tls-note' });
		updateTlsNote(tlsNote, st, this);

		var advanced = E('div', { 'class': 'nd-advanced' }, [
			E('span', {}, _('需要直接编辑完整 netdata.conf？')),
			E('a', {
				'class': 'nd-btn',
				'href': L.url('admin/status/netdata/advanced')
			}, [ E('span', { 'aria-hidden': 'true' }, '⌘'), _('编辑 netdata.conf') ])
		]);

		// This LuCI renders form maps asynchronously: m.render() returns a
		// Promise, it must be awaited instead of being embedded as a child
		// (which would show "[object Promise]" and no form at all).
		return m.render().then(function(formEl) {
			return E('div', { 'class': 'nd nd-config' }, [
				E('link', {
					'rel': 'stylesheet',
					'href': L.resource('netdata/ui.css')
				}),
				hero,
				tlsNote,
				formEl,
				advanced
			]);
		});
	},

	handleSaveApply: function(ev, mode) {
		var view = this;

		return this.super('handleSaveApply', [ ev, mode ]).then(function() {
			if (mode === '0')
				return;
			return view.applySettings();
		});
	},

	applySettings: function() {
		var view = this;
		var scheme = isHttps() ? 'https' : 'http';

		return fs.exec(CTL, [ 'apply', scheme ]).then(function(res) {
			var ok = res.code === 0;
			var msg = firstLine(res.stdout) || firstLine(res.stderr) ||
				(ok ? _('设置已应用。') : _('应用设置失败。'));

			ui.addNotification(null, E('p', msg), ok ? 'info' : 'error');

			return fetchStatus().then(function(st) {
				view.status = st;
				updateStatusDom(st);
				var note = document.getElementById('nd-tls-note');
				if (note)
					updateTlsNote(note, st, view);
			});
		}).catch(function(e) {
			ui.addNotification(null, E('p',
				_('应用设置失败：%s').format(e.message)), 'error');
		});
	},

	refreshStatus: function() {
		var view = this;

		return fetchStatus().then(function(st) {
			view.status = st;
			updateStatusDom(st);
			var note = document.getElementById('nd-tls-note');
			if (note)
				updateTlsNote(note, st, view);
			return st;
		});
	},

	syncProxy: function() {
		var view = this;

		return fs.exec(CTL, [ 'ensure', 'https' ]).then(function(res) {
			var st = parseStatus(res.stdout);
			var ok = st.proxy_ready === '1';
			var msg = ok ? _('反向代理已就绪。')
				: (st.proxy_error ? _('反向代理未就绪：%s').format(st.proxy_error)
				                  : _('反向代理未就绪，请检查 nginx 配置。'));

			ui.addNotification(null, E('p', msg), ok ? 'info' : 'error');
			return view.refreshStatus();
		}).catch(function(e) {
			ui.addNotification(null, E('p', e.message), 'error');
		});
	},

	enableHttps: function() {
		var view = this;

		return fs.exec(CTL, [ 'ensure', 'https' ]).then(function(res) {
			var st = parseStatus(res.stdout);
			var ok = st.ssl === '1';
			var msg = ok ? _('HTTPS 已启用。')
				: (st.tls_error ? _('无法启用 HTTPS：%s').format(st.tls_error)
				                : _('无法启用 HTTPS，请检查证书与 netdata-ssl。'));

			ui.addNotification(null, E('p', msg), ok ? 'info' : 'error');
			return view.refreshStatus();
		}).catch(function(e) {
			ui.addNotification(null, E('p', e.message), 'error');
		});
	}
});

function updateStatusDom(st) {
	var running = st.running === '1';
	var pill = document.getElementById('nd-pill');
	var pillText = document.getElementById('nd-pill-text');

	if (pill)
		pill.className = 'nd-pill ' + (running ? 'running' : 'stopped');
	if (pillText)
		pillText.textContent = running ? _('运行中') : _('已停止');

	var port = st.port || uci.get_first('netdata', 'netdata', 'port') || '19999';
	var url = buildUrl(st, port);
	var open = document.getElementById('nd-open');

	if (open) {
		open.href = url || '#';
		open.style.display = (url && running) ? '' : 'none';
	}

	setChip('nd-chip-port', _('端口'), st.port || '-');
	setChip('nd-chip-pid', _('PID'), running ? (st.pid || '-') : '-');
	setChip('nd-chip-version', _('版本'), st.version || '-');
	setChip('nd-chip-tls', _('连接'), connectionLabel(st));
	setChip('nd-chip-enabled', _('开机自启'), st.enabled === '1' ? _('是') : _('否'));
}

function updateTlsNoteInner(el, st, view) {
	while (el.firstChild)
		el.removeChild(el.firstChild);

	if (st.embed_proxy === '1') {
		if (st.proxy_ready === '1') {
			var note = [
				_('反向代理已就绪：/netdata/ → http://127.0.0.1:%s/（Netdata 保持 HTTP，HTTPS 页面可直接同源内嵌）。')
					.format(st.port || '19999')
			];
			if (st.proxy_error)
				note.push(E('span', { 'class': 'nd-sub' }, ' ' + _('反向代理提示：%s').format(st.proxy_error)));
			el.appendChild(E('div', { 'class': 'nd-note ok' }, note));
		}
		else {
			var children = [
				E('p', { 'class': 'nd-note error', 'style': 'margin:0 0 8px' },
					st.proxy_error ? _('反向代理未就绪：%s').format(st.proxy_error)
					               : _('反向代理未就绪，请检查 nginx 配置。'))
			];
			children.push(E('button', {
				'class': 'nd-btn primary',
				'click': ui.createHandlerFn(view, 'syncProxy')
			}, [ E('span', { 'aria-hidden': 'true' }, '↻'), _('重新检测代理') ]));
			el.appendChild(E('div', { 'class': 'nd-note' }, children));
		}
		return;
	}

	if (typeof st.tls === 'undefined') {
		el.appendChild(E('div', { 'class': 'nd-note error' },
			_('无法获取 TLS 状态，请检查 rpcd 与 netdata-ssl 是否正常。')));
		return;
	}

	if (st.tls !== '1') {
		el.appendChild(E('div', { 'class': 'nd-note error' },
			_('当前 Netdata 构建不支持 TLS。请安装 netdata-ssl 软件包后再启用 HTTPS。')));
		return;
	}

	if (st.ssl === '1') {
		var okNote = [
			_('HTTPS 已启用，证书：'),
			E('b', {}, st.cert || _('未知'))
		];

		if (st.cert_selfsigned === '1')
			okNote.push(E('span', { 'class': 'nd-sub' },
				_('（自签名证书，浏览器可能阻止在页面内嵌，建议使用受信任证书或从新窗口打开）')));

		el.appendChild(E('div', { 'class': 'nd-note ok' }, okNote));
		return;
	}

	if (isHttps()) {
		var children = [];

		if (st.tls_error)
			children.push(E('p', { 'class': 'nd-note error', 'style': 'margin:0 0 8px' },
				_('上次启用失败：%s').format(st.tls_error)));

		children.push(
			E('p', { 'style': 'margin:0 0 8px' },
				_('当前页面使用 HTTPS，Netdata 会自动复用 LuCI 证书开启原生 TLS 并重启服务。')),
			E('button', {
				'class': 'nd-btn primary',
				'click': ui.createHandlerFn(view, 'enableHttps')
			}, [ E('span', { 'aria-hidden': 'true' }, '🔒'), _('启用 HTTPS') ]));

		el.appendChild(E('div', { 'class': 'nd-note' }, children));
		return;
	}

	el.appendChild(E('div', { 'class': 'nd-note' },
		_('当前通过 HTTP 访问。使用 HTTPS 打开 LuCI 时会自动启用加密连接。')));
}

function updateTlsNote(el, st, view) {
	updateTlsNoteInner(el, st, view);

	var tier = st.mem_tier;
	if (tier === 'tiny' || tier === 'small' || tier === 'medium') {
		var label = tier === 'tiny' ? '≤64MB'
			: (tier === 'small' ? '≤128MB' : '≤256MB');
		var text = st.mem_guard
			? _('低内存保护（%s）：已自动调整 %s；可在功能设置中关闭自动保护。').format(label, st.mem_guard)
			: _('低内存模式（%s）：已采用较小的历史数据与采集配置。').format(label);
		el.appendChild(E('div', { 'class': 'nd-note' }, text));
	}
}
