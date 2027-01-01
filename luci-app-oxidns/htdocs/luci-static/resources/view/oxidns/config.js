'use strict';
'require view';
'require rpc';
'require ui';

var callConfigRead = rpc.declare({
	object: 'luci.oxidns',
	method: 'config_read',
	expect: {}
});

var callStatus = rpc.declare({
	object: 'luci.oxidns',
	method: 'status',
	expect: {}
});

var callConfigValidate = rpc.declare({
	object: 'luci.oxidns',
	method: 'config_validate',
	params: [ 'content' ],
	expect: {}
});

var callConfigSave = rpc.declare({
	object: 'luci.oxidns',
	method: 'config_save',
	params: [ 'content', 'base_mtime', 'restart' ],
	expect: {}
});

var configState = {};

function loadErrorMessage(err) {
	if (err && (err.message || err.error))
		return err.message || err.error;
	return _('Unable to load configuration.');
}

function valueOrDash(value) {
	if (value === null || value === undefined || value === '')
		return '-';
	return value;
}

function coreInstalled(status) {
	return !!(status && status.core && status.core.installed);
}

function textareaValue() {
	var textarea = document.getElementById('oxidns-config-content');
	return textarea ? textarea.value : '';
}

function setTextareaValue(content) {
	var textarea = document.getElementById('oxidns-config-content');
	if (!textarea)
		return;
	textarea.value = content || '';
	textarea.defaultValue = content || '';
}

function setStatus(message, kind) {
	var node = document.getElementById('oxidns-config-status');
	if (!node)
		return;
	node.textContent = message || '';
	node.className = message ? 'alert-message %s'.format(kind || 'info') : '';
	node.style.display = message ? '' : 'none';
}

function configErrorText(result) {
	var code = result && result.code;
	var detail = (result && (result.message || result.error)) || '';
	var text;

	switch (code) {
	case 'config_conflict':
		text = _('The configuration file changed on disk since it was loaded. Reload it before saving.');
		break;
	case 'missing_content':
		text = _('Configuration content is required.');
		break;
	case 'config_invalid':
		text = _('Configuration is invalid.');
		if (detail)
			text += '\n' + detail;
		break;
	case 'service_restart_failed':
		text = _('Configuration saved, but the OxiDNS service failed to restart.');
		if (result.detail)
			text += '\n' + result.detail;
		break;
	case 'service_unavailable':
		text = _('Configuration saved, but the OxiDNS init script was not found.');
		break;
	default:
		text = detail || _('Operation failed');
		break;
	}

	return text;
}

function configTextarea(content) {
	var value = content || '';
	var textarea = E('textarea', {
		'id': 'oxidns-config-content',
		'class': 'cbi-input-textarea',
		'style': 'width: 100%; min-height: 460px;',
		'spellcheck': 'false'
	});

	textarea.defaultValue = value;
	textarea.value = value;
	return textarea;
}

function runConfigCall(label, call, args, onSuccess) {
	ui.showModal(_('OxiDNS'), [
		E('p', { 'class': 'spinning' }, label)
	]);

	return L.resolveDefault(call.apply(null, args || []), null).then(function(result) {
		ui.hideModal();
		if (result && result.mtime)
			configState.mtime = result.mtime;
		if (!result || result.ok === false) {
			setStatus(configErrorText(result), 'danger');
			return;
		}
		if (onSuccess)
			onSuccess(result);
	}).catch(function(err) {
		ui.hideModal();
		setStatus(err.message || String(err), 'danger');
	});
}

function validateYaml() {
	return runConfigCall(_('Validating configuration...'), callConfigValidate, [
		textareaValue()
	], function() {
		setStatus(_('Configuration is valid.'), 'success');
	});
}

function reloadYaml() {
	ui.showModal(_('OxiDNS'), [
		E('p', { 'class': 'spinning' }, _('Reloading configuration...'))
	]);

	return L.resolveDefault(callConfigRead(), null).then(function(result) {
		ui.hideModal();
		if (!result || result.ok === false) {
			setStatus((result && (result.message || result.error)) || _('Unable to load configuration.'), 'danger');
			return;
		}
		configState.mtime = result.mtime;
		configState.path = result.path;
		setTextareaValue(result.content || '');
		setStatus(_('Configuration reloaded from disk.'), 'success');
	}).catch(function(err) {
		ui.hideModal();
		setStatus(err.message || String(err), 'danger');
	});
}

function saveYaml(restart) {
	return runConfigCall(restart ? _('Saving and restarting service...') : _('Saving configuration...'), callConfigSave, [
		textareaValue(),
		configState.mtime,
		restart
	], function(result) {
		setStatus(result.restart === 'requested'
			? _('Configuration saved and service restarted.')
			: _('Configuration saved.'), 'success');
	});
}

return view.extend({
	load: function() {
		var configPromise = L.resolveDefault(callConfigRead(), null).then(function(config) {
			return config || {
				ok: false,
				message: _('Unable to load configuration.')
			};
		}).catch(function(err) {
			return {
				ok: false,
				message: loadErrorMessage(err)
			};
		});

		return Promise.all([
			configPromise,
			L.resolveDefault(callStatus(), {})
		]).then(function(results) {
			return {
				config: results[0],
				status: results[1] || {}
			};
		});
	},

	render: function(data) {
		configState = data && data.config ? data.config : {};
		var statusState = data && data.status ? data.status : {};
		var readFailed = configState.ok === false;
		var configContent = configState.content || '';
		var configMessage = readFailed
			? (configState.message || _('Unable to load configuration.'))
			: '';

		if (readFailed && !coreInstalled(statusState)) {
			return E('div', { 'class': 'cbi-map' }, [
				E('h2', {}, _('OxiDNS Configuration')),
				E('div', { 'class': 'cbi-map-descr' },
					_('Edit, validate, and save the full OxiDNS YAML configuration file.')),
				E('div', { 'class': 'cbi-section' }, [
					E('div', { 'class': 'alert-message warning' },
						_('Install the OxiDNS core before editing the configuration.')),
					E('a', {
						'class': 'btn cbi-button cbi-button-action',
						'href': L.url('admin/services/oxidns/core')
					}, _('Install Core'))
				])
			]);
		}

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('OxiDNS Configuration')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Edit, validate, and save the full OxiDNS YAML configuration file.')),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('YAML')),
				E('div', { 'class': 'cbi-value' }, [
					E('div', { 'class': 'cbi-value-title' }, _('Path')),
					E('div', { 'class': 'cbi-value-field' }, [
						E('div', {}, valueOrDash(configState.path))
					])
				]),
				readFailed ? E('div', { 'class': 'alert-message warning' }, configMessage) : '',
				configTextarea(configContent),
				E('div', {
					'id': 'oxidns-config-status',
					'class': '',
					'style': 'display: none; margin-top: 1em; white-space: pre-wrap;'
				})
			]),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'click': function(ev) {
						ev.preventDefault();
						return reloadYaml();
					}
				}, _('Reload')),
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': function(ev) {
						ev.preventDefault();
						return validateYaml();
					}
				}, _('Validate')),
				E('button', {
					'class': 'btn cbi-button cbi-button-positive',
					'click': function(ev) {
						ev.preventDefault();
						return saveYaml(false);
					}
				}, _('Save')),
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': function(ev) {
						ev.preventDefault();
						return saveYaml(true);
					}
				}, _('Save & Restart'))
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
