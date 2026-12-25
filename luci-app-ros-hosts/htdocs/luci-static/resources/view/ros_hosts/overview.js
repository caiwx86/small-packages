'use strict';
'require view';
'require form';
'require rpc';
'require uci';

const callStatus = rpc.declare({ object: 'ros_hosts', method: 'status', expect: { '': {} } });
const callSync = rpc.declare({ object: 'ros_hosts', method: 'sync', expect: { '': {} } });
const callInventory = rpc.declare({ object: 'ros_hosts', method: 'inventory', expect: { '': {} } });
const callNames = rpc.declare({ object: 'ros_hosts', method: 'names', expect: { '': {} } });
const callSetname = rpc.declare({ object: 'ros_hosts', method: 'setname', params: ['mac', 'name'], expect: { '': {} } });
const callDelname = rpc.declare({ object: 'ros_hosts', method: 'delname', params: ['mac'], expect: { '': {} } });

const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i;

function makeButton(id, label, cls, onClick) {
	const attrs = { 'class': cls, 'type': 'button' };
	if (id) attrs.id = id;
	const b = E('button', attrs, label);
	if (onClick) b.addEventListener('click', onClick);
	return b;
}

function showMessage(el, text, ok) {
	if (!el) return;
	el.textContent = text || '';
	el.style.color = ok === false ? '#d63333' : '';
	el.style.display = text ? '' : 'none';
}

function fmtDevice(d) {
	const parts = [];
	if (d.ip) parts.push(d.ip);
	if (d.mac) parts.push(d.mac);
	if (d.name) parts.push(d.name + ' (' + d.source + ')');
	else parts.push('未命名 (' + d.source + ')');
	return parts.join(' · ');
}

return view.extend({
	load() {
		return Promise.all([uci.load('ros_hosts'), callStatus(), callInventory(), callNames()]);
	},

	render(initial) {
		const m = new form.Map('ros_hosts', 'RouterOS 主机名同步',
			'从主路由 RouterOS 的 DHCP 租约与 umdns mDNS 汇总设备名称，写入旁路由 /etc/ethers，让 LuCI 正确显示 Windows、随机 MAC 与静态 IP 设备。');

		/* ---------- 状态与手动同步 ---------- */
		let s = m.section(form.NamedSection, '_status');
		s.anonymous = true;
		s.render = function() {
			return E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '同步状态'),
				E('div', { 'id': 'ros-status', 'style': 'margin:8px 0;line-height:1.8' }, '正在读取状态…'),
				E('div', { 'style': 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0' }, [
					makeButton('ros-btn-sync', '立即同步', 'cbi-button cbi-button-apply'),
					E('a', { 'class': 'cbi-button', 'href': L.url('admin/network/ros_hosts/log') }, '查看同步日志')
				]),
				E('div', { 'id': 'ros-sync-msg', 'style': 'margin:6px 0;display:none' })
			]);
		};

		/* ---------- 手工命名 ---------- */
		s = m.section(form.NamedSection, '_names');
		s.anonymous = true;
		s.render = function() {
			return E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, '设备手工命名（IP / MAC → 设备名或机型备注）'),
				E('p', { 'style': 'opacity:.8;margin:6px 0' },
					'优先级高于 RouterOS 租约与 mDNS；适合静态 IP、不发 DHCP/mDNS 的设备，或给设备写机型备注。支持中文与空格。'),
				E('p', { 'style': 'opacity:.8;margin:6px 0' },
					'命名会自动备份到 /etc/ros_hosts.backup 并加入 sysupgrade 保留列表；系统升级后重新安装本插件即会自动恢复，无需重新命名。'),
				E('div', { 'style': 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0' }, [
					E('label', {}, '筛选: '),
					E('input', { 'id': 'ros-filter', 'type': 'text', 'class': 'cbi-input-text', 'placeholder': '输入 IP、MAC 或当前名称', 'style': 'width:220px' }),
					E('label', {}, '选择设备: '),
					E('select', { 'id': 'ros-device', 'class': 'cbi-input-select', 'style': 'min-width:340px;max-width:100%' })
				]),
				E('div', { 'style': 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0' }, [
					E('label', {}, '设备名 / 机型备注: '),
					E('input', { 'id': 'ros-name', 'type': 'text', 'class': 'cbi-input-text', 'placeholder': '例如：客厅 NAS / 中兴 Mesh 节点 1', 'style': 'min-width:280px;max-width:100%' }),
					makeButton('ros-btn-setname', '保存名称', 'cbi-button cbi-button-positive'),
					makeButton('ros-btn-delname', '删除命名', 'cbi-button cbi-button-negative')
				]),
				E('div', { 'id': 'ros-name-msg', 'style': 'margin:6px 0;display:none' }),
				E('h4', { 'style': 'margin:14px 0 6px' }, '已手工命名'),
				E('div', { 'id': 'ros-named-list' })
			]);
		};

		/* ---------- RouterOS 连接配置 ---------- */
		s = m.section(form.NamedSection, 'general', 'ros_hosts', 'RouterOS 连接与采集设置');
		let o;
		o = s.option(form.Flag, 'enabled', '启用同步');
		o.rmempty = false;
		o = s.option(form.ListValue, 'transport', '读取方式');
		o.value('api', 'RouterOS API（端口 8728，推荐）');
		o.value('ssh', 'SSH（端口 22，需 ROS 开启 SSH 与密钥登录）');
		o.default = 'api';
		o.rmempty = false;
		o = s.option(form.Value, 'ros_host', '主路由地址');
		o.placeholder = '10.0.10.1';
		o.rmempty = false;
		o = s.option(form.Value, 'ros_port', '端口');
		o.datatype = 'uinteger';
		o.placeholder = '8728';
		o = s.option(form.Value, 'ros_user', '用户名');
		o.placeholder = 'api';
		o = s.option(form.Value, 'ros_password', '密码');
		o.password = true;
		o = s.option(form.Value, 'interval', '同步间隔（分钟）');
		o.datatype = 'uinteger';
		o.default = '5';
		o = s.option(form.Flag, 'use_mdns', '合并 umdns mDNS 名称');
		o.default = o.enabled;

		// Save config first, then apply immediately so changes take effect at once.
		const originalSave = m.save.bind(m);
		m.save = function() {
			return originalSave.apply(m, arguments).then(function() {
				showMessage(nodes.querySelector('#ros-sync-msg'), '配置已保存，正在同步…', true);
				return callSync();
			}).then(function(res) {
				showMessage(nodes.querySelector('#ros-sync-msg'),
					(res && res.output) ? res.output : '同步完成', res && res.ok);
				return refresh();
			});
		};

		let nodes = null;
		let devices = [];

		function renderStatus(st) {
			const box = nodes.querySelector('#ros-status');
			if (!box || !st) return;
			const umdns = st.umdns || {};
			const persist = st.persist || {};
			const items = [
				'上次同步: ' + (st.last || '从未'),
				'写入名称: ' + (st.count || 0) + ' 条',
				'发现设备: ' + (st.device_count || 0) + ' 台',
				'手工命名: ' + (st.named_count || 0) + ' 条',
				'umdns: ' + ((umdns.enabled && umdns.running) ? '运行中（' + (umdns.network || 'lan') + '）' : '异常'),
				'升级保护: ' + ((persist.keep_d || persist.sysupgrade_conf) ?
					'已启用（备份 ' + (persist.backup_count || 0) + ' 条）' : '未启用')
			];
			box.textContent = items.join('　|　');
		}

		function fillDeviceSelect() {
			const sel = nodes.querySelector('#ros-device');
			if (!sel) return;
			const filter = (nodes.querySelector('#ros-filter').value || '').toLowerCase().trim();
			const current = sel.value;
			const list = devices.filter(function(d) {
				return !filter || (d.ip || '').toLowerCase().indexOf(filter) >= 0 ||
					(d.mac || '').toLowerCase().indexOf(filter) >= 0 ||
					(d.name || '').toLowerCase().indexOf(filter) >= 0;
			});
			sel.innerHTML = '';
			list.forEach(function(d) {
				const opt = E('option', { 'value': d.mac }, fmtDevice(d));
				sel.appendChild(opt);
			});
			if (list.some(function(d) { return d.mac === current; })) sel.value = current;
			syncNameInput();
		}

		function syncNameInput() {
			const sel = nodes.querySelector('#ros-device');
			const inp = nodes.querySelector('#ros-name');
			if (!sel || !inp) return;
			const d = devices.find(function(x) { return x.mac === sel.value; });
			inp.value = d && d.name ? d.name : '';
		}

		function renderNamed(entries) {
			const box = nodes.querySelector('#ros-named-list');
			if (!box) return;
			box.innerHTML = '';
			if (!entries || !entries.length) {
				box.appendChild(E('em', {}, '暂无手工命名'));
				return;
			}
			const table = E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, 'IP'),
					E('th', { 'class': 'th' }, 'MAC'),
					E('th', { 'class': 'th' }, '设备名 / 备注'),
					E('th', { 'class': 'th' }, '操作')
				])
			]);
			entries.forEach(function(e) {
				const dev = devices.find(function(x) { return x.mac === e.mac; });
				const tr = E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td' }, (dev && dev.ip) ? dev.ip : '-'),
					E('td', { 'class': 'td' }, e.mac),
					E('td', { 'class': 'td' }, e.name),
					E('td', { 'class': 'td' }, makeButton(null, '删除', 'cbi-button cbi-button-negative', function() {
						doDelname(e.mac);
					}))
				]);
				table.appendChild(tr);
			});
			box.appendChild(table);
		}

		function refresh() {
			return Promise.all([callStatus(), callInventory(), callNames()]).then(function(res) {
				const st = res[0] || {};
				const inv = res[1] || {};
				const nm = res[2] || {};
				devices = Array.isArray(inv.devices) ? inv.devices : [];
				renderStatus(st);
				fillDeviceSelect();
				renderNamed(Array.isArray(nm.entries) ? nm.entries : []);
			});
		}

		function doSync() {
			const msg = nodes.querySelector('#ros-sync-msg');
			showMessage(msg, '正在从 RouterOS 同步…', true);
			return callSync().then(function(res) {
				showMessage(msg, (res && res.output) ? res.output : (res && res.ok ? '同步完成' : '同步失败'), res && res.ok);
				return refresh();
			}, function(err) {
				showMessage(msg, '同步失败: ' + err, false);
			});
		}

		function doSetname() {
			const sel = nodes.querySelector('#ros-device');
			const inp = nodes.querySelector('#ros-name');
			const msg = nodes.querySelector('#ros-name-msg');
			const mac = (sel.value || '').toUpperCase();
			const name = (inp.value || '').trim();
			if (!MAC_RE.test(mac)) {
				showMessage(msg, '请先选择一个设备', false);
				return;
			}
			if (!name) {
				showMessage(msg, '请输入设备名或机型备注', false);
				return;
			}
			showMessage(msg, '正在保存…', true);
			callSetname(mac, name).then(function(res) {
				showMessage(msg, (res && res.ok) ? ('已保存: ' + mac + ' → ' + name) : ('保存失败: ' + (res && res.error)), res && res.ok);
				return refresh();
			}, function(err) {
				showMessage(msg, '保存失败: ' + err, false);
			});
		}

		function doDelname(mac) {
			const msg = nodes.querySelector('#ros-name-msg');
			showMessage(msg, '正在删除…', true);
			callDelname(mac.toUpperCase()).then(function(res) {
				showMessage(msg, (res && res.ok) ? ('已删除: ' + mac) : ('删除失败: ' + (res && res.error)), res && res.ok);
				return refresh();
			}, function(err) {
				showMessage(msg, '删除失败: ' + err, false);
			});
		}

		return m.render().then(function(mapEl) {
			nodes = mapEl;
			nodes.querySelector('#ros-btn-sync').addEventListener('click', doSync);
			nodes.querySelector('#ros-btn-setname').addEventListener('click', doSetname);
			nodes.querySelector('#ros-btn-delname').addEventListener('click', function() {
				doDelname(nodes.querySelector('#ros-device').value);
			});
			nodes.querySelector('#ros-filter').addEventListener('input', fillDeviceSelect);
			nodes.querySelector('#ros-device').addEventListener('change', syncNameInput);

			renderStatus(initial[1]);
			devices = (initial[2] && initial[2].devices) || [];
			renderNamed((initial[3] && initial[3].entries) || []);
			fillDeviceSelect();
			return nodes;
		});
	}
});
