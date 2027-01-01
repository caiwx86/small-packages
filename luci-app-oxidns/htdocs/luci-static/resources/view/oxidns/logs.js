'use strict';
'require view';
'require rpc';
'require poll';

var callLogsRecent = rpc.declare({
	object: 'luci.oxidns',
	method: 'logs_recent',
	params: [ 'limit' ],
	expect: {}
});

var state = {
	lines: [],
	pending: [],
	rawLines: [],
	paused: false,
	followTail: true,
	limit: 100,
	clearBaseline: null
};

function byId(id) {
	return document.getElementById(id);
}

function normalizeLines(result) {
	var lines = result && result.lines;
	return Array.isArray(lines) ? lines : [];
}

function trimClearedLines(lines) {
	var baseline = state.clearBaseline;
	var remove = 0;

	if (!baseline || !baseline.length)
		return lines;

	for (var i = Math.min(baseline.length, lines.length); i > 0; i--) {
		var match = true;

		for (var j = 0; j < i; j++) {
			if (baseline[baseline.length - i + j] !== lines[j]) {
				match = false;
				break;
			}
		}

		if (match) {
			remove = i;
			break;
		}
	}

	if (remove > 0)
		return lines.slice(remove);

	return lines;
}

function afterPaint(fn) {
	if (window.requestAnimationFrame)
		window.requestAnimationFrame(fn);
	else
		window.setTimeout(fn, 0);
}

function isNearBottom(node) {
	return node.scrollHeight - node.scrollTop - node.clientHeight < 24;
}

function scrollLogToBottom() {
	var log = byId('oxidns-log-lines');
	if (log)
		log.scrollTop = log.scrollHeight;
}

function lineClass(line) {
	if (/\b(ERROR|FATAL|PANIC)\b/.test(line))
		return 'color: var(--err, #e5534b)';
	if (/\b(WARN|WARNING)\b/.test(line))
		return 'color: var(--warn, #d29922)';
	if (/\bDEBUG\b/.test(line))
		return 'color: var(--text-3, #8b949e)';
	return '';
}

function renderLines() {
	var log = byId('oxidns-log-lines');
	if (!log)
		return;

	var empty = byId('oxidns-log-empty');
	var shouldFollow = state.followTail || isNearBottom(log);

	while (log.firstChild)
		log.removeChild(log.firstChild);

	if (!state.lines.length) {
		if (empty)
			empty.style.display = '';
	} else {
		if (empty)
			empty.style.display = 'none';

		for (var i = 0; i < state.lines.length; i++) {
			var style = lineClass(state.lines[i]);
			if (style)
				log.appendChild(E('span', { 'style': style }, state.lines[i]));
			else
				log.appendChild(document.createTextNode(state.lines[i]));

			if (i < state.lines.length - 1)
				log.appendChild(document.createTextNode('\n'));
		}
	}

	if (shouldFollow) {
		state.followTail = true;
		afterPaint(scrollLogToBottom);
	}
}

function updatePauseButton() {
	var button = byId('oxidns-log-pause-toggle');
	if (!button)
		return;

	button.textContent = state.paused ? _('Resume') : _('Pause');
	button.className = 'btn cbi-button cbi-button-%s'.format(state.paused ? 'positive' : 'neutral');
}

function refreshLogs() {
	return L.resolveDefault(callLogsRecent(state.limit), null).then(function(result) {
		if (!result || result.ok === false)
			return;

		state.rawLines = normalizeLines(result);

		var lines = trimClearedLines(state.rawLines);

		if (state.paused)
			state.pending = lines;
		else
			state.lines = lines;

		renderLines();
	});
}

function setPaused(paused) {
	state.paused = paused;
	if (!paused && state.pending.length) {
		state.lines = state.pending;
		state.pending = [];
	}
	updatePauseButton();
	renderLines();
}

function togglePaused() {
	return setPaused(!state.paused);
}

function clearLogs() {
	var currentLines = state.paused && state.pending.length
		? state.pending.slice()
		: state.lines.slice();
	var baseline = state.rawLines.length
		? state.rawLines.slice()
		: currentLines;

	if (baseline.length)
		state.clearBaseline = baseline;

	state.lines = [];
	state.pending = [];
	state.followTail = true;
	renderLines();
}

function controlButton(id, label, handler, style) {
	var attrs = {
		'class': 'btn cbi-button cbi-button-%s'.format(style || 'neutral'),
		'click': function(ev) {
			ev.preventDefault();
			return handler();
		}
	};

	if (id)
		attrs.id = id;

	return E('button', attrs, label);
}

return view.extend({
	load: function() {
		return Promise.resolve({
			ok: true,
			source: 'logread',
			lines: []
		});
	},

	render: function(initial) {
		state.lines = normalizeLines(initial);
		state.pending = [];
		state.rawLines = state.lines.slice();
		state.paused = false;
		state.followTail = true;
		state.clearBaseline = null;
		window.setTimeout(refreshLogs, 0);
		poll.add(refreshLogs, 1);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('OxiDNS Logs')),
			E('div', { 'class': 'cbi-map-descr' },
				_('View recent OxiDNS entries from OpenWrt logread.')),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Recent logs')),
				E('div', {
					'class': 'button-row',
					'style': 'justify-content: flex-start; margin: 0 0 .75rem;'
				}, [
					controlButton('oxidns-log-pause-toggle', _('Pause'), togglePaused, 'neutral'),
					controlButton(null, _('Refresh'), refreshLogs, 'action'),
					controlButton(null, _('Clear'), clearLogs, 'neutral')
				]),
				E('div', {
					'id': 'oxidns-log-empty',
					'class': 'cbi-value-description',
					'style': 'display: none; margin-bottom: .5rem;'
				}, _('No log entries found.')),
				E('pre', {
					'id': 'oxidns-log-lines',
					'scroll': function(ev) {
						state.followTail = isNearBottom(ev.target);
					},
					'style': 'box-sizing: border-box; height: 62vh; min-height: 18em; max-height: 44em; margin: 0; overflow: auto; overflow-wrap: anywhere;'
				})
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
