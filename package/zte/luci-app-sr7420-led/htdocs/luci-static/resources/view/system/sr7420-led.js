'use strict';
'require view';
'require rpc';
'require ui';

/*
 * SR7420 LED board control.
 *
 * All work is done by /usr/sbin/sr7420-led through the rpcd object
 * luci.sr7420-led.  The page never writes sysfs directly.
 */

var callStatus = rpc.declare({
	object: 'luci.sr7420-led',
	method: 'status',
	expect: { '': {} }
});

var callConfig = rpc.declare({
	object: 'luci.sr7420-led',
	method: 'get_config',
	expect: { '': {} }
});

var callPreview = rpc.declare({
	object: 'luci.sr7420-led',
	method: 'preview',
	params: [ 'mode', 'red', 'green', 'blue', 'bright', 'speed' ],
	expect: { '': {} }
});

var callApply = rpc.declare({
	object: 'luci.sr7420-led',
	method: 'apply',
	params: [ 'event' ],
	expect: { '': {} }
});

var callOff = rpc.declare({
	object: 'luci.sr7420-led',
	method: 'off',
	expect: { '': {} }
});

var callBlink = rpc.declare({
	object: 'luci.sr7420-led',
	method: 'blink',
	params: [ 'count', 'on_ms', 'off_ms' ],
	expect: { '': {} }
});

var callSetScene = rpc.declare({
	object: 'luci.sr7420-led',
	method: 'set_scene',
	params: [ 'name', 'mode', 'red', 'green', 'blue', 'bright', 'speed', 'enable' ],
	expect: { '': {} }
});

var callSetGlobal = rpc.declare({
	object: 'luci.sr7420-led',
	method: 'set_global',
	params: [ 'key', 'value' ],
	expect: { '': {} }
});

var callSetGpio = rpc.declare({
	object: 'luci.sr7420-led',
	method: 'set_gpio',
	params: [ 'led', 'state', 'count', 'on_ms', 'off_ms' ],
	expect: { '': {} }
});

var callRestart = rpc.declare({
	object: 'luci.sr7420-led',
	method: 'restart',
	expect: { '': {} }
});

var callTakeover = rpc.declare({
	object: 'luci.sr7420-led',
	method: 'takeover',
	expect: { '': {} }
});

var MODES = [
	{ value: 0, label: '恒亮' },
	{ value: 1, label: '呼吸' },
	{ value: 2, label: '闪烁（实验）' },
	{ value: 3, label: '爆闪' },
	{ value: 4, label: '流光' },
	{ value: 5, label: '彩色渐变（实验）' },
	{ value: 6, label: '彩色呼吸（实验）' },
	{ value: 7, label: '彩色闪烁（实验）' },
	{ value: 8, label: '彩色爆闪（实验）' },
	{ value: 254, label: '全关' }
];

var SPEEDS = [
	{ value: 1, label: '1 最快' },
	{ value: 2, label: '2 快' },
	{ value: 3, label: '3 中' },
	{ value: 4, label: '4 较慢' },
	{ value: 5, label: '5 最慢' }
];

var COLORS = [ '#ff0000', '#ff651b', '#ffff00', '#00f8f8', '#ff00ff', '#0525ff', '#ffffff' ];

var SCENE_NAMES = [ 'starting', 'startup', 'speedup', 'night', 'highload', 'attacked', 'mesh', 'offline', 'nobreak' ];

var SCENE_LABELS = {
	starting: '开机 STARTING',
	startup: '就绪 STARTUP',
	speedup: '加速 SPEEDUP',
	night: '夜间 NIGHT',
	highload: '高负载 HIGHLOAD',
	attacked: '被攻击 ATTACKED',
	mesh: 'MESH 组网',
	offline: '断网 OFFLINE',
	nobreak: '勿扰 NOBREAK'
};

function toInt(value, fallback, min, max) {
	var n = parseInt(value, 10);

	if (isNaN(n))
		return fallback;

	return Math.min(max, Math.max(min, n));
}

function hexToRgb(hex) {
	var m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');

	if (!m)
		return null;

	return [ parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16) ];
}

function rgbToHex(r, g, b) {
	function part(v) {
		var s = Math.max(0, Math.min(255, parseInt(v, 10) || 0)).toString(16);
		return (s.length < 2) ? '0' + s : s;
	}

	return '#' + part(r) + part(g) + part(b);
}

function modeLabel(value) {
	var i;

	for (i = 0; i < MODES.length; i++)
		if (MODES[i].value == value)
			return MODES[i].label;

	return String(value);
}

function selectOptions(list, current) {
	return list.map(function(item) {
		var attrs = { 'value': String(item.value) };

		if (String(item.value) === String(current))
			attrs.selected = 'selected';

		return E('option', attrs, item.label);
	});
}

function sceneNameOptions(names, labels, current) {
	return names.map(function(name) {
		var attrs = { 'value': name };

		if (name === current)
			attrs.selected = 'selected';

		return E('option', attrs, labels[name] || name);
	});
}

return view.extend({
	load: function() {
		return Promise.all([ callStatus(), callConfig() ]).then(function(res) {
			return {
				status: res[0] || {},
				config: res[1] || {}
			};
		}).catch(function(err) {
			return {
				status: {},
				config: {},
				error: (err && err.message) ? err.message : String(err)
			};
		});
	},

	notifyResult: function(res, okText) {
		if (res && res.ok === 1)
			ui.addNotification(null, E('p', {}, okText), 'info');
		else
			ui.addNotification(null, E('p', {},
				(res && res.message) ? res.message : '操作失败'), 'danger');
	},

	notifyError: function(err) {
		ui.addNotification(null, E('p', {},
			'操作失败：' + ((err && err.message) ? err.message : String(err))), 'danger');
	},

	runCall: function(promise, okText) {
		var self = this;

		return promise.then(function(res) {
			self.notifyResult(res, okText);
			return res;
		}).catch(function(err) {
			self.notifyError(err);
			return null;
		});
	},

	readQuick: function() {
		var rgb = hexToRgb(document.getElementById('qc-color').value) || [ 255, 255, 255 ];

		return {
			mode: toInt(document.getElementById('qc-mode').value, 0, 0, 254),
			rgb: rgb,
			bright: toInt(document.getElementById('qc-bright').value, 100, 0, 100),
			speed: toInt(document.getElementById('qc-speed').value, 5, 1, 5)
		};
	},

	handleQuickPreview: function() {
		var q = this.readQuick();

		return this.runCall(callPreview(q.mode, q.rgb[0], q.rgb[1], q.rgb[2], q.bright, q.speed),
			'已下发预览：' + modeLabel(q.mode) + ' ' + rgbToHex(q.rgb[0], q.rgb[1], q.rgb[2]));
	},

	handleQuickColor: function(hex) {
		document.getElementById('qc-color').value = hex;
		return this.handleQuickPreview();
	},

	handleQuickOff: function() {
		return this.runCall(callOff(), '灯板已关闭');
	},

	handleQuickBlink: function() {
		return this.runCall(callBlink(2, 200, 250), '已闪两下');
	},

	handlePreviewScene: function(name) {
		var mode = toInt(document.getElementById('sc-' + name + '-mode').value, 0, 0, 254);
		var rgb = hexToRgb(document.getElementById('sc-' + name + '-color').value) || [ 255, 255, 255 ];
		var bright = toInt(document.getElementById('sc-' + name + '-bright').value, 100, 0, 100);
		var speed = toInt(document.getElementById('sc-' + name + '-speed').value, 5, 1, 5);

		return this.runCall(callPreview(mode, rgb[0], rgb[1], rgb[2], bright, speed),
			'已预览场景 ' + (SCENE_LABELS[name] || name));
	},

	handleApplyScene: function() {
		return this.runCall(callApply('ready'), '已应用就绪场景');
	},

	handleSaveScenes: function() {
		var self = this;
		var chain = Promise.resolve();

		this.sceneNames.forEach(function(name) {
			chain = chain.then(function() {
				var mode = toInt(document.getElementById('sc-' + name + '-mode').value, 0, 0, 254);
				var rgb = hexToRgb(document.getElementById('sc-' + name + '-color').value) || [ 255, 255, 255 ];
				var bright = toInt(document.getElementById('sc-' + name + '-bright').value, 100, 0, 100);
				var speed = toInt(document.getElementById('sc-' + name + '-speed').value, 5, 1, 5);
				var enable = document.getElementById('sc-' + name + '-enable').checked ? 1 : 0;

				return callSetScene(name, mode, rgb[0], rgb[1], rgb[2], bright, speed, enable)
					.then(function(res) {
						if (!res || res.ok !== 1)
							throw new Error((res && res.message) ? res.message : ('保存场景 ' + name + ' 失败'));
					});
			});
		});

		return chain.then(function() {
			ui.addNotification(null, E('p', {}, '场景已保存（配置写入 /etc/config/sr7420-led）'), 'info');
		}).catch(function(err) {
			self.notifyError(err);
		});
	},

	handleSaveGlobal: function() {
		var self = this;
		var pairs = [
			[ 'boot_scene', document.getElementById('g-boot').value ],
			[ 'ready_scene', document.getElementById('g-ready').value ],
			[ 'offline_scene', document.getElementById('g-offline').value ],
			[ 'night_scene', document.getElementById('g-night-scene').value ],
			[ 'night_enable', document.getElementById('g-night-enable').checked ? 1 : 0 ],
			[ 'night_start', document.getElementById('g-night-start').value ],
			[ 'night_end', document.getElementById('g-night-end').value ],
			[ 'ready_delay', toInt(document.getElementById('g-ready-delay').value, 8, 0, 600) ],
			[ 'gpio_boot', document.getElementById('g-gpio-boot').value ],
			[ 'gpio_ready', document.getElementById('g-gpio-ready').value ],
			[ 'gpio_offline', document.getElementById('g-gpio-offline').value ],
			[ 'enabled', document.getElementById('g-enabled').checked ? 1 : 0 ]
		];
		var chain = Promise.resolve();

		pairs.forEach(function(pair) {
			chain = chain.then(function() {
				return callSetGlobal(pair[0], pair[1]).then(function(res) {
					if (!res || res.ok !== 1)
						throw new Error((res && res.message) ? res.message : ('保存 ' + pair[0] + ' 失败'));
				});
			});
		});

		return chain.then(function() {
			return callRestart();
		}).then(function(res) {
			self.notifyResult(res, '设置已保存，灯效服务已重启');
		}).catch(function(err) {
			self.notifyError(err);
		});
	},

	handleGpio: function(led, state) {
		if (state === 'blink')
			return this.runCall(callSetGpio(led, 'blink', 2, 200, 250), (led === 'red' ? '红灯' : '白灯') + '已闪两下');

		return this.runCall(callSetGpio(led, state, 0, 0, 0),
			(led === 'red' ? '红灯' : '白灯') + (state === 'on' ? '已点亮' : '已关闭'));
	},

	handleTakeover: function() {
		var self = this;

		return this.runCall(callTakeover(), '已接管灯效，旧的 ledboard 脚本已停用')
			.then(function() {
				window.setTimeout(function() { location.reload(); }, 1500);
			});
	},

	renderStatus: function(status, config) {
		var global = config.global || {};
		var scenes = config.scenes || [];
		var scene = status.scene || '-';
		var label = SCENE_LABELS[scene] || scene;
		var i;

		for (i = 0; i < scenes.length; i++)
			if (scenes[i].name === scene && scenes[i].label)
				label = scenes[i].label + ' (' + scene + ')';

		var rows = [
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'data-title': 'LED 灯板（MCU）' },
					status.mcu ? E('span', { 'class': 'ifacebadge' }, '在线 ' + (status.frame || '')) : E('span', { 'class': 'ifacebadge' }, '未找到 MCU'))
			]),
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'data-title': '当前场景' },
					E('span', {}, label + ' · ' + modeLabel(status.mode) + ' · ' +
						rgbToHex(status.red, status.green, status.blue) + ' · 亮度 ' + status.bright + '% · 速度 ' + status.speed))
			]),
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'data-title': '控制模式' },
					status.control === 'active' ? 'sr7420-led 正在驱动灯效' :
					(status.control === 'passive' ? '旧 ledboard 脚本仍在驱动（本工具被动模式）' : '未运行'))
			])
		];

		var children = [
			E('h3', {}, '运行状态'),
			E('table', { 'class': 'table' }, rows)
		];

		if (status.control === 'passive') {
			children.push(E('div', { 'class': 'cbi-section' }, [
				E('p', { 'class': 'alert-message warning' },
					'检测到旧的 /etc/init.d/ledboard 仍在运行，两个组件会互相覆盖灯效。'),
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': ui.createHandlerFn(this, 'handleTakeover')
				}, '接管灯效（禁用旧脚本）')
			]));
		}

		var self = this;

		[ 'red', 'white' ].forEach(function(led) {
			var dev = (status.gpio && status.gpio[led]) || {};
			var name = (led === 'red') ? '红灯 RED' : '白灯 WHITE';

			children.push(E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'data-title': name },
						name + (dev.present ? '（brightness=' + dev.brightness + ', trigger=' + dev.trigger + '）' : '（未找到）')),
					E('td', { 'class': 'td' }, [
						E('button', {
							'class': 'btn cbi-button',
							'click': ui.createHandlerFn(self, 'handleGpio', led, 'on')
						}, '点亮'),
						' ',
						E('button', {
							'class': 'btn cbi-button',
							'click': ui.createHandlerFn(self, 'handleGpio', led, 'off')
						}, '熄灭'),
						' ',
						E('button', {
							'class': 'btn cbi-button',
							'click': ui.createHandlerFn(self, 'handleGpio', led, 'blink')
						}, '闪两下')
					])
				])
			]));
		});

		return E('div', { 'class': 'cbi-section' }, children);
	},

	renderQuick: function(status) {
		var mode = toInt(status.mode, 0, 0, 254);
		var color = rgbToHex(status.red, status.green, status.blue);

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, '快速控制（MCU 灯效）'),
			E('div', { 'class': 'cbi-map-descr' },
				'颜色 + 亮度 + 速度 + 九种 MCU 模式。预览立即生效但不写入配置，改完场景后点“保存场景”。'),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, '模式'),
				E('div', { 'class': 'cbi-value-field' },
					E('select', { 'id': 'qc-mode' }, selectOptions(MODES, mode)))
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, '颜色'),
				E('div', { 'class': 'cbi-value-field' },
					[E('input', { 'id': 'qc-color', 'type': 'color', 'value': color }), ' '].concat(COLORS.map(function(hex) {
						return E('button', {
							'class': 'btn cbi-button',
							'style': 'background:' + hex + ';width:1.8em;height:1.8em;margin-right:2px',
							'title': hex,
							'click': ui.createHandlerFn(this, 'handleQuickColor', hex)
						}, '');
					}, this)))
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, '亮度 (%)'),
				E('div', { 'class': 'cbi-value-field' },
					E('input', { 'id': 'qc-bright', 'type': 'number', 'min': 0, 'max': 100, 'value': toInt(status.bright, 100, 0, 100) }))
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, '速度'),
				E('div', { 'class': 'cbi-value-field' },
					E('select', { 'id': 'qc-speed' }, selectOptions(SPEEDS, toInt(status.speed, 5, 1, 5))))
			]),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-action important',
					'click': ui.createHandlerFn(this, 'handleQuickPreview')
				}, '应用预览'),
				' ',
				E('button', {
					'class': 'btn cbi-button',
					'click': ui.createHandlerFn(this, 'handleQuickBlink')
				}, '闪两下'),
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-negative',
					'click': ui.createHandlerFn(this, 'handleQuickOff')
				}, '关闭灯板')
			])
		]);
	},

	renderScenes: function(config) {
		var scenes = (config.scenes || []).slice();
		var byName = {};
		var names = [];
		var self = this;

		scenes.forEach(function(sc) {
			byName[sc.name] = sc;
			names.push(sc.name);
		});

		SCENE_NAMES.forEach(function(name) {
			if (names.indexOf(name) < 0)
				names.push(name);
		});

		this.sceneNames = names;

		var header = E('tr', { 'class': 'tr table-titles' }, [
			E('th', { 'class': 'th' }, '场景'),
			E('th', { 'class': 'th' }, '模式'),
			E('th', { 'class': 'th' }, '颜色'),
			E('th', { 'class': 'th' }, '亮度'),
			E('th', { 'class': 'th' }, '速度'),
			E('th', { 'class': 'th' }, '启用'),
			E('th', { 'class': 'th' }, '操作')
		]);

		var rows = names.map(function(name) {
			var sc = byName[name] || {
				mode: 0, red: 255, green: 255, blue: 255, bright: 100, speed: 5, enable: 1
			};

			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'data-title': '场景' },
					E('strong', {}, SCENE_LABELS[name] || name),
					E('br'),
					E('small', {}, sc.label || '')),
				E('td', { 'class': 'td', 'data-title': '模式' },
					E('select', { 'id': 'sc-' + name + '-mode' }, selectOptions(MODES, sc.mode))),
				E('td', { 'class': 'td', 'data-title': '颜色' },
					E('input', { 'id': 'sc-' + name + '-color', 'type': 'color', 'value': rgbToHex(sc.red, sc.green, sc.blue) })),
				E('td', { 'class': 'td', 'data-title': '亮度' },
					E('input', { 'id': 'sc-' + name + '-bright', 'type': 'number', 'min': 0, 'max': 100, 'value': sc.bright })),
				E('td', { 'class': 'td', 'data-title': '速度' },
					E('select', { 'id': 'sc-' + name + '-speed' }, selectOptions(SPEEDS, sc.speed))),
				E('td', { 'class': 'td', 'data-title': '启用' },
					E('input', { 'id': 'sc-' + name + '-enable', 'type': 'checkbox', 'checked': (sc.enable == 1) ? 'checked' : null })),
				E('td', { 'class': 'td', 'data-title': '操作' },
					E('button', {
						'class': 'btn cbi-button',
						'click': ui.createHandlerFn(this, 'handlePreviewScene', name)
					}, '预览'))
			]);
		}, this);

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, '九种场景（对齐原厂 STARTING…NOBREAK 事件）'),
			E('div', { 'class': 'cbi-map-descr' },
				'模式 2/3/5/6/7/8 的原厂行为尚未在本板逐项实测，标注“实验”；0/1/4 已由原厂固件日志证实。'),
			E('table', { 'class': 'table' }, [ header ].concat(rows)),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-save',
					'click': ui.createHandlerFn(this, 'handleSaveScenes')
				}, '保存场景'),
				' ',
				E('button', {
					'class': 'btn cbi-button',
					'click': ui.createHandlerFn(this, 'handleApplyScene')
				}, '应用就绪场景')
			])
		]);
	},

	renderEvents: function(config) {
		var global = config.global || {};
		var scenes = config.scenes || [];
		var labels = {};
		var names = [];

		scenes.forEach(function(sc) {
			names.push(sc.name);
			labels[sc.name] = sc.label || (SCENE_LABELS[sc.name] || sc.name);
		});
		SCENE_NAMES.forEach(function(name) {
			if (names.indexOf(name) < 0) {
				names.push(name);
				labels[name] = SCENE_LABELS[name] || name;
			}
		});

		function sceneSelect(id, current) {
			return E('select', { 'id': id }, sceneNameOptions(names, labels, current));
		}

		var presets = [
			{ value: 'white', label: '白灯亮、红灯灭' },
			{ value: 'red', label: '红灯亮、白灯灭' },
			{ value: 'both', label: '两个都亮' },
			{ value: 'off', label: '两个都灭' },
			{ value: 'keep', label: '保持不变' }
		];

		function presetSelect(id, current) {
			return E('select', { 'id': id }, selectOptions(presets, current));
		}

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, '事件映射与状态灯'),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, '总开关'),
				E('div', { 'class': 'cbi-value-field' },
					E('input', { 'id': 'g-enabled', 'type': 'checkbox', 'checked': (global.enabled == 1) ? 'checked' : null }),
					' 启用灯效服务')
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, '开机场景'),
				E('div', { 'class': 'cbi-value-field' }, sceneSelect('g-boot', global.boot_scene || 'starting'))
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, '就绪 / WAN 上线'),
				E('div', { 'class': 'cbi-value-field' }, sceneSelect('g-ready', global.ready_scene || 'startup'))
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, 'WAN 断线'),
				E('div', { 'class': 'cbi-value-field' }, sceneSelect('g-offline', global.offline_scene || 'offline'))
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, '开机→就绪延时（秒）'),
				E('div', { 'class': 'cbi-value-field' },
					E('input', { 'id': 'g-ready-delay', 'type': 'number', 'min': 0, 'max': 600, 'value': global.ready_delay || 8 }))
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, '夜间模式'),
				E('div', { 'class': 'cbi-value-field' }, [
					E('input', { 'id': 'g-night-enable', 'type': 'checkbox', 'checked': (global.night_enable == 1) ? 'checked' : null }),
					' 启用 ',
					E('input', { 'id': 'g-night-start', 'type': 'time', 'value': global.night_start || '23:00' }),
					' 至 ',
					E('input', { 'id': 'g-night-end', 'type': 'time', 'value': global.night_end || '07:00' }),
					' 场景 ',
					sceneSelect('g-night-scene', global.night_scene || 'night')
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, '开机时状态灯'),
				E('div', { 'class': 'cbi-value-field' }, presetSelect('g-gpio-boot', global.gpio_boot || 'red'))
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, '就绪时状态灯'),
				E('div', { 'class': 'cbi-value-field' }, presetSelect('g-gpio-ready', global.gpio_ready || 'white'))
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, '断线时状态灯'),
				E('div', { 'class': 'cbi-value-field' }, presetSelect('g-gpio-offline', global.gpio_offline || 'red'))
			]),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-save',
					'click': ui.createHandlerFn(this, 'handleSaveGlobal')
				}, '保存并应用')
			])
		]);
	},

	render: function(data) {
		var status = data.status || {};
		var config = data.config || {};

		var children = [
			E('h2', {}, 'SR7420 灯板与状态灯'),
			E('div', { 'class': 'cbi-map-descr' },
				'三片 RGB 灯板由 PY32F030 MCU（i2c0 0x38）驱动，写 8 字节帧 [模式][R][G][B][亮度][速度][00][00]；' +
				'内核 LED class 只会发“恒亮”，所以灯效走 MCU 原始帧通道。红白状态灯是普通 gpio-led（低电平点亮）。')
		];

		if (data.error)
			children.push(E('div', { 'class': 'cbi-section' }, [
				E('p', { 'class': 'alert-message warning' },
					'读取 LED 状态失败：' + data.error + '（确认 sr7420-led 与 rpcd 已安装并运行）')
			]));

		children.push(this.renderStatus(status, config));
		children.push(this.renderQuick(status));
		children.push(this.renderScenes(config));
		children.push(this.renderEvents(config));
		children.push(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, '说明'),
			E('ul', {}, [
				E('li', {}, '亮度是 MCU 帧里的 0-100 字节（与内核 LED class 的 0-255 通道缩放不是一回事）。'),
				E('li', {}, '速度 1 最快、5 最慢；仅对动画模式（呼吸/闪烁/爆闪/流光等）有效。'),
				E('li', {}, '“勿扰”场景默认全关；夜间模式到点自动切场景，跳过时间未同步的开机早期。'),
				E('li', {}, '红白状态灯由 /etc/config/system 的 “config led” 与 /etc/init.d/led 管理，本页按钮只做即时覆盖。'),
				E('li', {}, '命令行等价入口：sr7420-led {status|scene|preview|color|blink|gpio|set-scene|set-global}。')
			])
		]));

		return E('div', { 'class': 'cbi-map' }, children);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
