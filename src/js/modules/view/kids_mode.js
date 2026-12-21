import app from './../../app.js';
import config from './../../config.js';
import Base_tools_class from './../../core/base-tools.js';
import Helper_class from './../../libs/helpers.js';

const tools = ['brush', 'pencil', 'fill', 'blur'];
// Color grid, one array for each row. All rows have the same length.
const palette = [
	['#000000', '#808080', '#ffffff', '#8b4513'],
	['#ff0000', '#ffa500', '#ffff00', '#ffc0cb'],
	['#008000', '#00ffff', '#0000ff', '#800080'],
];

class View_kids_mode_class {

	constructor() {
		this.Helper = new Helper_class();
		this.Base_tools = new Base_tools_class();
		this.active = false;
		this.delete_times = [];
		this.preview_shown = false;
		// Capture phase runs before the tool handlers on document.
		window.addEventListener('keydown', (event) => this.on_key(event), { capture: true });
		// The preview circle stays until the mouse moves.
		// Tools that draw their own cursor set the class again after this handler.
		window.addEventListener('mousemove', () => {
			if (this.preview_shown) {
				this.preview_shown = false;
				const element = document.getElementById('mouse');
				element.style.background = '';
				element.className = '';
			}
		}, { capture: true });
		// Bubble phase: this runs after the tool handlers on document.
		for (const name of ['mouseup', 'touchend']) {
			window.addEventListener(name, () => setTimeout(() => this.merge_stroke(), 0));
		}
		document.addEventListener('fullscreenchange', () => {
			if (this.active && !document.fullscreenElement) {
				this.set_mode(false);
			}
			else if (this.active) {
				this.fit();
			}
		});
		// Fullscreen changes the viewport after set_mode() returns.
		window.addEventListener('resize', () => {
			if (this.active) {
				this.fit();
			}
		});
	}

	toggle() {
		this.set_mode(!this.active);
	}

	set_mode(on) {
		this.active = on;
		document.body.classList.toggle('kids_mode', on);
		if (on && !document.fullscreenElement) {
			document.documentElement.requestFullscreen().catch(() => { });
		}
		else if (!on && document.fullscreenElement) {
			document.exitFullscreen();
		}
		if (on) {
			this.ensure_base();
		}
		// Wait for the layout change, then fit the canvas.
		requestAnimationFrame(() => this.fit());
	}

	// White full-canvas image layer. All painting ends up in this layer.
	base_params() {
		const canvas = document.createElement('canvas');
		canvas.width = config.WIDTH;
		canvas.height = config.HEIGHT;
		const ctx = canvas.getContext('2d');
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		return {
			type: 'image', name: 'Background', data: canvas.toDataURL('image/png'),
			x: 0, y: 0, width: canvas.width, height: canvas.height,
		};
	}

	ensure_base() {
		if (config.layer.type == null) {
			app.State.do_action(new app.Actions.Insert_layer_action(this.base_params()));
		}
	}

	// Merge the finished brush or pencil stroke layer into the layer under it.
	merge_stroke() {
		const layer = config.layer;
		if (!this.active || !layer || !['brush', 'pencil'].includes(layer.type)
			|| layer.type != config.TOOL.name || layer.status == 'draft' || config.layers.length < 2) {
			return;
		}
		// After an undo, a merge would drop the redo steps. Wait for the next stroke.
		if (app.State.action_history_index < app.State.action_history.length) {
			return;
		}
		app.GUI.modules['layer/merge'].merge();
	}

	fit() {
		app.GUI.prepare_canvas();
		app.GUI.GUI_preview.zoom_auto();
	}

	on_key(event) {
		if (!this.active || this.Helper.is_input(event.target)
			|| event.ctrlKey || event.metaKey || event.altKey) {
			return;
		}
		const code = event.code;
		const key = event.key;
		const digit = /^(Digit|Numpad)(\d)$/.exec(code);
		if (code == 'Escape') {
			this.set_mode(false);
		}
		else if (digit && digit[2] == '0') {
			app.GUI.GUI_tools.activate_tool('erase');
		}
		else if (digit) {
			const name = tools[digit[2] - 1];
			if (!name) {
				return;
			}
			app.GUI.GUI_tools.activate_tool(name);
		}
		else if (code == 'NumpadAdd' || key == '+' || key == '=') {
			this.change_size(1);
		}
		else if (code == 'NumpadSubtract' || key == '-') {
			this.change_size(-1);
		}
		else if (code == 'ArrowRight') {
			this.change_color(0, 1);
		}
		else if (code == 'ArrowLeft') {
			this.change_color(0, -1);
		}
		else if (code == 'ArrowDown') {
			this.change_color(1, 0);
		}
		else if (code == 'ArrowUp') {
			this.change_color(-1, 0);
		}
		else if (key == 'Delete' || code == 'NumpadDecimal') {
			// A held key must not count as several presses.
			if (!event.repeat) {
				this.count_delete();
			}
		}
		else {
			return;
		}
		event.preventDefault();
		event.stopImmediatePropagation();
	}

	change_size(direction) {
		const tool = config.TOOL;
		if (!tool || !tool.attributes || tool.attributes.size === undefined) {
			return;
		}
		const attr = tool.attributes;
		const old = typeof attr.size === 'object' ? attr.size.value : attr.size;
		let value = Math.round(direction > 0 ? old * 1.25 : old / 1.25);
		if (value == old) {
			value += direction;
		}
		value = Math.min(200, Math.max(1, value));
		if (typeof attr.size === 'object') {
			attr.size.value = value;
		}
		else {
			attr.size = value;
		}
		app.GUI.GUI_tools.save_attribute(tool.name, 'size', value);
		app.GUI.GUI_tools.show_action_attributes();
		this.show_preview();
	}

	// Move in the color grid. Rows and columns wrap around.
	change_color(row_step, col_step) {
		const rows = palette.length;
		const cols = palette[0].length;
		const flat = palette.flat();
		const index = Math.max(0, flat.indexOf(String(config.COLOR).toLowerCase()));
		const row = (Math.floor(index / cols) + row_step + rows) % rows;
		const col = (index % cols + col_step + cols) % cols;
		const hex = palette[row][col];
		app.GUI.GUI_colors.set_color({ hex: hex });
		this.show_preview(hex);
	}

	// Reuse the #mouse cursor element. It does not change layer data.
	show_preview(color = '') {
		let size = config.TOOL && config.TOOL.attributes && config.TOOL.attributes.size;
		if (size === undefined) {
			if (!color) {
				return;
			}
			// Tools without a size (fill) show a 30 px color circle.
			size = 30 / config.ZOOM;
		}
		const mouse = config.mouse;
		const x = mouse && mouse.x !== undefined ? mouse.x : config.WIDTH / 2;
		const y = mouse && mouse.y !== undefined ? mouse.y : config.HEIGHT / 2;
		const value = typeof size === 'object' ? size.value : size;
		// show_mouse_cursor hides circles under 5 screen px, so small sizes show at 6 px.
		this.Base_tools.show_mouse_cursor(x, y, Math.max(value, 6 / config.ZOOM), 'circle');
		document.getElementById('mouse').style.background = color;
		this.preview_shown = true;
	}

	// Four presses within 2 seconds reset the drawing to one white layer.
	count_delete() {
		const now = Date.now();
		this.delete_times = this.delete_times.filter(t => now - t < 2000);
		this.delete_times.push(now);
		if (this.delete_times.length >= 4) {
			this.delete_times = [];
			app.State.do_action(new app.Actions.Bundle_action('kids_clear', 'Clear', [
				new app.Actions.Reset_layers_action(false),
				new app.Actions.Insert_layer_action(this.base_params()),
			]));
		}
	}
}

export default View_kids_mode_class;
