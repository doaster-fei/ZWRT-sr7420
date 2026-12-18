'use strict';
'require view';
'require rpc';
'require ui';

/*
 * SR7420 MLO (Multi-Link Operation) hot switch.
 *
 * The page only calls /usr/libexec/rpcd/luci.sr7420-mlo, which in turn calls
 * /usr/sbin/sr7420-mlo.  Nothing here writes /etc/config/wireless directly:
 * the CLI is the single source of truth and performs "wifi reload" so the
 * change is applied without rebooting the device.
 */

var callStatus = rpc.declare({
	object: 'luci.sr7420-mlo',
	method: 'status',
	expect: { '': {} }
});

var callSet = rpc.declare({
	object: 'luci.sr7420-mlo',
	method: 'set',
	params: [ 'enable', 'reload' ],
	expect: { '': {} }
});

function asList(value) {
	if (!value)
		return [];

	return (value instanceof Array) ? value : [ value ];
}

return view.extend({
	load: function() {
		return callStatus().then(function(status) {
			return { status: status || {} };
		}).catch(function(err) {
			return {
				status: {},
				error: (err && err.message) ? err.message : String(err)
			};
		});
	},

	notifyError: function(err) {
		ui.addNotification(null, E('p', {},
			'操作失败：' + ((err && err.message) ? err.message : String(err))), 'danger');
	},

	handleApply: function() {
		var input = document.getElementById('mlo-enable');
		var enable = input && input.checked ? 1 : 0;

		return callSet(enable, 1).then(function(res) {
			if (!res || res.ok !== 1)
				throw new Error((res && res.message) ? res.message : '保存 MLO 设置失败');

			ui.addNotification(null, E('p', {},
				enable ? 'MLO 已开启，正在热重载 WiFi（约 3 秒，客户端会短暂重连）'
				       : 'MLO 已关闭，正在热重载 WiFi（约 3 秒，客户端会短暂重连）'),
				'info');

			window.setTimeout(function() { location.reload(); }, 3500);
		}).catch(this.notifyError);
	},

	handleRefresh: function() {
		location.reload();
	},

	renderStatus: function(status) {
		var radios = asList(status.radios);
		var mld = asList(status.mld);
		var anyMlo = false;
		var i;

		for (i = 0; i < radios.length; i++)
			if (radios[i] && radios[i].mlo == 1)
				anyMlo = true;

		var state;

		if (status.configured != 1)
			state = '未找到 radio0/radio1 的 AP wifi-iface（/etc/config/wireless 是否已生成？）';
		else if (status.enabled == 1)
			state = '已开启（2.4G + 5G 组成 MLD，客户端可双链路）';
		else if (anyMlo)
			state = '部分开启（只有部分 radio 的 mlo=1，建议重新应用一次）';
		else
			state = '已关闭（普通 2.4G / 5G 双频 AP）';

		var rows = [
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'data-title': 'MLO 状态' }, state)
			]),
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'data-title': 'MLD 接口' },
					mld.length ? mld.join('、') : '无（MLO 关闭或尚未完成热重载）')
			]),
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'data-title': 'wifi reload' },
					status.wifi_available == 1 ? '可用（/sbin/wifi）'
					                           : '不可用：找不到 wifi 命令，无法热应用')
			])
		];

		for (i = 0; i < radios.length; i++) {
			var r = radios[i] || {};
			var selfText = !r.present ? '未配置'
				: (r.mlo == 1 ? '开启（mlo=1）' : '关闭（mlo=0）');

			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'data-title': r.radio || 'radio' },
					(r.radio || '-') + '：' + selfText +
					(r.present && r.section ? '（wireless.' + r.section + '.mlo）' : ''))
			]));
		}

		var children = [
			E('h3', {}, '运行状态'),
			E('table', { 'class': 'table' }, rows)
		];

		if (status.wifi_available != 1 || status.configured != 1)
			children.push(E('p', { 'class': 'alert-message warning' },
				status.configured != 1
					? '没有找到可用的 radio0/radio1 AP 配置，请先在“网络 → 无线”里创建 2.4G/5G AP。'
					: '当前镜像缺少 wifi 命令，修改 MLO 后无法热重载；请检查 wifi-scripts 是否安装。'));

		if (status.enabled == 1)
			children.push(E('p', {}, '客户端现在应能看到名为 ap-mld0 / ap-mld1 的 MLD AP，并可用 2.4G+5G 双链路连接。'));
		else if (status.configured == 1)
			children.push(E('p', {}, 'MLO 关闭时恢复为普通的 2.4G 与 5G 两个 AP；驱动级 MLO 支持仍然保留，可随时再开启。'));

		return E('div', { 'class': 'cbi-section' }, children);
	},

	render: function(data) {
		var status = data.status || {};

		var children = [
			E('h2', {}, 'SR7420 MLO 开关'),
			E('div', { 'class': 'cbi-map-descr' },
				'MLO（Multi-Link Operation）把 2.4 GHz 与 5 GHz 两个 AP 组成一个 MLD，' +
				'客户端可以同时使用两条链路。开关写入 /etc/config/wireless 的 ' +
				'wireless.default_radio0.mlo / wireless.default_radio1.mlo，' +
				'并通过 wifi reload 热生效（无需重启设备）。')
		];

		if (data.error)
			children.push(E('p', { 'class': 'alert-message warning' },
				'读取 MLO 状态失败：' + data.error +
				'（确认 sr7420-led 与 rpcd 已安装，且 /usr/sbin/sr7420-mlo 存在）'));

		children.push(this.renderStatus(status));

		children.push(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, '切换'),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, '启用 MLO'),
				E('div', { 'class': 'cbi-value-field' }, [
					E('input', {
						'id': 'mlo-enable',
						'type': 'checkbox',
						'checked': (status.enabled == 1) ? 'checked' : null
					}),
					' 2.4G + 5G 双链路（取消勾选 = 普通双频 AP）'
				])
			]),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-apply important',
					'click': ui.createHandlerFn(this, 'handleApply')
				}, '应用并热重载'),
				' ',
				E('button', {
					'class': 'btn cbi-button',
					'click': ui.createHandlerFn(this, 'handleRefresh')
				}, '刷新状态')
			])
		]));

		children.push(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, '说明'),
			E('ul', {}, [
				E('li', {}, '切换只影响 hostapd 层（是否创建 MLD AP），不重启设备；wifi reload 通常 3 秒左右完成。'),
				E('li', {}, '切换过程中客户端会短暂断线并自动重连；已连接的 MLO 会话会断开一次。'),
				E('li', {}, '如果 MLO 导致客户端兼容性问题，关闭开关即可回到普通双频，不需要重刷固件。'),
				E('li', {}, '命令行等价入口：sr7420-mlo status / on / off / toggle；' +
					'修改后可用 sr7420-mlo status json 查看 ap-mld* 接口是否出现。')
			])
		]));

		return E('div', { 'class': 'cbi-map' }, children);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
