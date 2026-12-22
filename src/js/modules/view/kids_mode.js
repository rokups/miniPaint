import app from './../../app.js';
import config from './../../config.js';
import Base_tools_class from './../../core/base-tools.js';
import Helper_class from './../../libs/helpers.js';

const tools = ['brush', 'pencil', 'fill', 'blur'];
// Left and right arrows move through this list.
const palette = [
	'#000000', '#404040', '#808080', '#c0c0c0', '#ffffff',
	'#4a2508', '#8b4513', '#d2a679', '#ffdbac',
	'#800000', '#ff0000', '#ff7f7f', '#ff6600', '#ffa500', '#ffd700', '#ffff00', '#ffffa0',
	'#b0ff00', '#32cd32', '#008000', '#004d00', '#98fb98',
	'#008080', '#00ffff', '#87ceeb', '#1e90ff', '#0000ff', '#000080',
	'#4b0082', '#800080', '#b266ff', '#ff00ff', '#ff1493', '#ffc0cb',
];

class View_kids_mode_class {

	constructor() {
		this.Helper = new Helper_class();
		this.Base_tools = new Base_tools_class();
		this.active = false;
		this.delete_times = [];
		this.held = false;
		this.restarting = false;
		this.changes = [];
		this.path = [];
		this.pressed = false;
		this.last_mouse = null;
		this.palette_element = document.createElement('div');
		this.palette_element.id = 'kids_palette';
		for (const color of palette) {
			const item = document.createElement('div');
			item.style.background = color;
			this.palette_element.appendChild(item);
		}
		document.body.appendChild(this.palette_element);
		// Capture phase runs before the tool handlers on document.
		window.addEventListener('keydown', (event) => this.on_key(event), { capture: true });
		for (const name of ['mousedown', 'mousemove', 'mouseup']) {
			window.addEventListener(name, (event) => this.track_mouse(event), { capture: true });
		}
		// No wheel zoom. This also stops the browser zoom on Ctrl + wheel.
		window.addEventListener('wheel', (event) => {
			if (this.active) {
				event.preventDefault();
				event.stopImmediatePropagation();
			}
		}, { capture: true, passive: false });
		// Bubble phase: draw the circle after the tools draw or hide their own cursor.
		for (const name of ['mousemove', 'touchmove']) {
			window.addEventListener(name, () => {
				if (this.active) {
					this.show_preview();
				}
			});
		}
		// Bubble phase: this runs after the tool handlers on document.
		for (const name of ['mouseup', 'touchend']) {
			window.addEventListener(name, () => this.merge_stroke());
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
		// A release after an exit is not tracked.
		this.held = false;
		document.body.classList.toggle('kids_mode', on);
		if (on && !document.fullscreenElement) {
			document.documentElement.requestFullscreen().catch(() => { });
		}
		else if (!on && document.fullscreenElement) {
			document.exitFullscreen();
		}
		if (on) {
			this.ensure_base();
			this.mark_color();
			this.show_preview();
		}
		else {
			const element = document.getElementById('mouse');
			element.style.background = '';
			element.className = '';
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

	track_mouse(event) {
		if (!this.active || !event.isTrusted) {
			return;
		}
		this.last_mouse = event;
		if (event.type == 'mousedown' && event.button == 0) {
			this.held = ['canvas_minipaint', 'main_wrapper'].includes(event.target.id);
			if (this.held && (this.restarting || this.is_busy())) {
				// The tools can not start now. Record the stroke and send it later.
				this.path = [event];
				this.pressed = true;
				event.stopImmediatePropagation();
				if (!this.restarting) {
					this.restart(false);
				}
			}
			return;
		}
		if (this.restarting && this.held && this.path.length) {
			this.path.push(event);
		}
		if (event.type == 'mouseup' && event.button == 0) {
			this.held = false;
			if (this.restarting) {
				// The stroke is complete. Queue it, so the next press does not replace it.
				const path = this.path;
				const pressed = this.pressed;
				this.path = [];
				this.changes.push(() => this.send_stroke(path, pressed, true));
				event.stopImmediatePropagation();
			}
		}
	}

	// Send a mouse event to the tools, at the position of the source event.
	send_mouse(type, source) {
		document.getElementById('canvas_minipaint').dispatchEvent(new MouseEvent(type, {
			bubbles: true, cancelable: true, clientX: source.clientX, clientY: source.clientY,
		}));
	}

	// Merge, blur, erase, fill and clear run async. A stroke that starts before they end is lost.
	is_busy() {
		return app.State.pending_actions > 0
			|| (config.layer && config.layer.link && config.layer.link.complete === false);
	}

	// Apply a change. A layer has one color and one size, so a change during a stroke
	// ends the stroke and starts a new one at the same point.
	change(apply, split) {
		if (!this.restarting && (!split || (!this.held && !this.is_busy()))) {
			apply();
			return;
		}
		this.changes.push(apply);
		if (!this.restarting) {
			this.path = this.held ? [this.last_mouse] : [];
			this.pressed = false;
			this.restart(this.held);
		}
	}

	// End the open stroke, wait for the async actions, apply the queue, continue a held stroke.
	async restart(end_stroke) {
		this.restarting = true;
		try {
			if (end_stroke) {
				this.send_mouse('mouseup', this.last_mouse);
			}
			while (this.is_busy() || this.changes.length) {
				if (this.is_busy()) {
					await new Promise(resolve => setTimeout(resolve, 5));
				}
				else {
					await this.changes.shift()();
				}
			}
		}
		finally {
			this.restarting = false;
		}
		const path = this.path;
		this.path = [];
		this.send_stroke(path, this.pressed, false);
	}

	send_stroke(path, pressed, complete) {
		// Fill acts on a press, so it needs a real click.
		if (!this.active || !path.length || (config.TOOL.name == 'fill' && !pressed)) {
			return;
		}
		this.send_mouse('mousedown', path[0]);
		// A move at the release point would turn a dot into an empty line.
		for (const event of path.slice(1)) {
			if (event.type == 'mousemove') {
				this.send_mouse('mousemove', event);
			}
		}
		if (complete) {
			this.send_mouse('mouseup', path[path.length - 1]);
		}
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
			this.change_tool('erase');
		}
		else if (digit) {
			const name = tools[digit[2] - 1];
			if (!name) {
				return;
			}
			this.change_tool(name);
		}
		else if (code == 'NumpadAdd' || key == '+' || key == '=') {
			this.change(() => this.change_size(1), this.is_drawing_tool());
		}
		else if (code == 'NumpadSubtract' || key == '-') {
			this.change(() => this.change_size(-1), this.is_drawing_tool());
		}
		else if (code == 'ArrowRight') {
			this.change(() => this.change_color(1), this.is_drawing_tool());
		}
		else if (code == 'ArrowLeft') {
			this.change(() => this.change_color(-1), this.is_drawing_tool());
		}
		else if (code == 'ArrowDown' || code == 'ArrowUp') {
			// No action. The select tool must not move the layer.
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

	// These tools store the color and size in the stroke layer.
	is_drawing_tool() {
		return ['brush', 'pencil'].includes(config.TOOL.name);
	}

	change_tool(name) {
		this.change(async () => {
			await app.GUI.GUI_tools.activate_tool(name);
			this.show_preview();
		}, name != config.TOOL.name);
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

	// Move in the color list. The ends wrap around.
	change_color(step) {
		const index = palette.indexOf(String(config.COLOR).toLowerCase());
		const hex = palette[(Math.max(0, index) + step + palette.length) % palette.length];
		app.GUI.GUI_colors.set_color({ hex: hex });
		this.mark_color();
		this.show_preview(hex);
	}

	mark_color() {
		const index = palette.indexOf(String(config.COLOR).toLowerCase());
		[...this.palette_element.children].forEach((item, i) => item.classList.toggle('selected', i == index));
	}

	// Reuse the #mouse cursor element. It does not change layer data.
	show_preview(color = '') {
		let size = config.TOOL && config.TOOL.attributes && config.TOOL.attributes.size;
		if (size === undefined) {
			// Tools without a size (fill) show a 30 px circle.
			size = 30 / config.ZOOM;
		}
		const mouse = config.mouse;
		const x = mouse && mouse.x !== undefined ? mouse.x : config.WIDTH / 2;
		const y = mouse && mouse.y !== undefined ? mouse.y : config.HEIGHT / 2;
		const value = typeof size === 'object' ? size.value : size;
		// show_mouse_cursor hides circles under 5 screen px, so small sizes show at 6 px.
		this.Base_tools.show_mouse_cursor(x, y, Math.max(value, 6 / config.ZOOM), 'circle');
		document.getElementById('mouse').style.background = color;
	}

	// Four presses within 2 seconds reset the drawing to one white layer.
	count_delete() {
		const now = Date.now();
		this.delete_times = this.delete_times.filter(t => now - t < 2000);
		this.delete_times.push(now);
		if (this.delete_times.length >= 4) {
			this.delete_times = [];
			this.change(() => app.State.do_action(new app.Actions.Bundle_action('kids_clear', 'Clear', [
				new app.Actions.Reset_layers_action(false),
				new app.Actions.Insert_layer_action(this.base_params()),
			])), true);
		}
	}
}

export default View_kids_mode_class;
