'use strict';
'require view';
'require rpc';

const callLogData = rpc.declare({ object: 'ros_hosts', method: 'log_data', expect: { '': {} } });
const callLogClear = rpc.declare({ object: 'ros_hosts', method: 'log_clear', expect: { '': {} } });

return view.extend({
	load() {
		return callLogData();
	},

	render(initial) {
		const box = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, 'RouterOS 主机名同步日志'),
			E('p', { 'style': 'opacity:.8;margin:6px 0' },
				'记录每次同步的来源统计、名称变更（+ 新增 / ~ 改名 / - 移除）与手工命名操作，最多保留 300 行。'),
			E('div', { 'style': 'display:flex;gap:8px;margin:10px 0' }, [
				E('button', {
					'id': 'ros-log-refresh', 'type': 'button', 'class': 'cbi-button cbi-button-apply'
				}, '刷新'),
				E('button', {
					'id': 'ros-log-clear', 'type': 'button', 'class': 'cbi-button cbi-button-negative'
				}, '清空日志'),
				E('a', { 'class': 'cbi-button', 'href': L.url('admin/network/ros_hosts') }, '返回配置')
			]),
			E('pre', {
				'id': 'ros-log-text',
				'style': 'white-space:pre-wrap;word-break:break-word;max-height:70vh;overflow:auto;padding:10px;border:1px solid rgba(128,128,128,.35);border-radius:4px;font-size:12px;line-height:1.6'
			})
		]);

		const pre = box.querySelector('#ros-log-text');

		function setLines(lines) {
			pre.textContent = (lines && lines.length) ? lines.join('\n') : '（暂无日志）';
		}

		function refresh() {
			return callLogData().then(function(res) {
				setLines((res && res.lines) || []);
			});
		}

		setLines((initial && initial.lines) || []);

		box.querySelector('#ros-log-refresh').addEventListener('click', refresh);
		box.querySelector('#ros-log-clear').addEventListener('click', function() {
			callLogClear().then(refresh);
		});

		const timer = setInterval(function() {
			if (!document.contains(box)) {
				clearInterval(timer);
				return;
			}
			refresh();
		}, 5000);

		return box;
	}
});
