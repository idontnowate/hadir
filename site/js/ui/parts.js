/* عناصر مشتركة بين الشاشات: الأيقونات، النوافذ، التبويبات، حالات الغياب، والرسوم البيانية. */
import { ICONS, F, LEVEL } from './store.js';

export const Icon = {
  props: { name: String },
  computed: { svg() { return ICONS[this.name] || ''; } },
  template: '<span class="ic" aria-hidden="true" v-html="svg"></span>',
};

let uid = 0;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]';
const dialogs = []; // the open dialogs, the last one on top

/** What every dialog does: takes the focus, keeps Tab inside, closes with Escape, and gives the focus back. */
export const dialog = {
  mounted(el, { value }) {
    const d = { el, close: value, from: document.activeElement };
    el._dialog = d;
    dialogs.push(d);
    d.key = (e) => {
      if (dialogs[dialogs.length - 1] !== d) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); d.close(); return; }
      if (e.key !== 'Tab') return;
      const all = [...el.querySelectorAll(FOCUSABLE)].filter((x) => x.offsetParent !== null);
      if (!all.length) return;
      const at = all.indexOf(document.activeElement);
      if (e.shiftKey ? at <= 0 : at === all.length - 1 || at < 0) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0].focus(); }
    };
    document.addEventListener('keydown', d.key, true);
    const first = el.querySelector('[autofocus]') || el.querySelector('.modal-body input:not([type=file]), .modal-body textarea, .modal-body select') || el;
    first.focus({ preventScroll: true });
  },
  updated(el, { value }) { el._dialog.close = value; },
  unmounted(el) {
    const d = el._dialog;
    dialogs.splice(dialogs.indexOf(d), 1);
    document.removeEventListener('keydown', d.key, true);
    if (d.from && d.from.isConnected) d.from.focus({ preventScroll: true });
  },
};

export const Modal = {
  directives: { dialog },
  props: { title: String, wide: Boolean, xwide: Boolean, icon: String },
  emits: ['close'],
  data() { return { id: `dlg${++uid}` }; },
  methods: { close() { this.$emit('close'); } },
  template: `
    <div class="overlay" @mousedown.self="close">
      <div class="modal" :class="{ wide, xwide }" role="dialog" aria-modal="true" :aria-labelledby="id" tabindex="-1" v-dialog="close">
        <div class="modal-head">
          <ic v-if="icon" :name="icon" class="modal-ic"/>
          <h2 class="grow" :id="id">{{ title }}</h2>
          <button class="btn ghost icon sm" @click="close" aria-label="إغلاق"><ic name="x"/></button>
        </div>
        <div class="modal-body"><slot/></div>
        <div class="modal-foot" v-if="$slots.foot"><slot name="foot"/></div>
      </div>
    </div>`,
};

export const Stepper = {
  props: { modelValue: Number, min: { type: Number, default: 0 }, max: { type: Number, default: 20 }, label: { type: String, default: 'العدد' } },
  emits: ['update:modelValue'],
  methods: {
    set(v) { this.$emit('update:modelValue', Math.min(this.max, Math.max(this.min, v))); },
  },
  template: `
    <div class="stepper" role="group" :aria-label="label">
      <button type="button" @click="set(modelValue + 1)" :disabled="modelValue >= max" :aria-label="'زيادة ' + label">+</button>
      <span class="num" aria-live="polite">{{ modelValue }}</span>
      <button type="button" @click="set(modelValue - 1)" :disabled="modelValue <= min" :aria-label="'إنقاص ' + label">−</button>
    </div>`,
};

export const Toggle = {
  props: { modelValue: Boolean, title: String, desc: String },
  emits: ['update:modelValue'],
  template: `
    <label class="check">
      <span class="switch"><input type="checkbox" role="switch" :checked="modelValue" @change="$emit('update:modelValue', $event.target.checked)"><span></span></span>
      <span><b>{{ title }}</b><small v-if="desc">{{ desc }}</small></span>
    </label>`,
};

/** A labelled field: <field label="..."> connects the label with the control inside. */
export const Field = {
  props: { label: String, hint: String },
  data() { return { id: `f${++uid}` }; },
  mounted() { this.wire(); },
  updated() { this.wire(); },
  methods: {
    wire() {
      const el = this.$refs.box.querySelector('input, select, textarea');
      if (!el) return;
      if (!el.id) el.id = this.id;
      this.$refs.label.htmlFor = el.id;
      if (this.hint) el.setAttribute('aria-describedby', `${this.id}h`);
    },
  },
  template: '<div class="field" ref="box"><label ref="label">{{ label }}</label><slot/><span class="hint" v-if="hint" :id="id + \'h\'">{{ hint }}</span></div>',
};

/** Tabs: [{id, label, icon, count}]; the arrow keys move between them. */
export const Tabs = {
  props: { tabs: Array, modelValue: String, label: String },
  emits: ['update:modelValue'],
  mounted() { this.show(); },
  updated() { this.show(); },
  methods: {
    /** On a narrow screen the row of tabs is longer than the screen: keep the open one in sight. */
    show() {
      const box = this.$refs.list;
      const on = box.querySelector('.active');
      if (!on || box.scrollWidth <= box.clientWidth) return;
      const [a, b] = [on.getBoundingClientRect(), box.getBoundingClientRect()];
      box.scrollLeft += a.left + a.width / 2 - (b.left + b.width / 2);
    },
    move(e) {
      const step = { ArrowLeft: 1, ArrowRight: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const i = this.tabs.findIndex((t) => t.id === this.modelValue);
      const next = this.tabs[(i + step + this.tabs.length) % this.tabs.length];
      this.$emit('update:modelValue', next.id);
      this.$nextTick(() => this.$refs.list.querySelector('[aria-selected=true]')?.focus());
    },
  },
  template: `
    <div class="tabs" role="tablist" :aria-label="label" ref="list" @keydown="move">
      <button v-for="t in tabs" :key="t.id" type="button" role="tab" class="tab" :class="{ active: t.id === modelValue }" :aria-selected="t.id === modelValue ? 'true' : 'false'"
        :tabindex="t.id === modelValue ? 0 : -1" @click="$emit('update:modelValue', t.id)">
        <ic v-if="t.icon" :name="t.icon"/>{{ t.label }}<span class="count num" v-if="t.count != null">{{ t.count }}</span>
      </button>
    </div>`,
};

/** The absence level of a student: icon, name and, with `stats`, the share of absences behind it. */
export const LevelTag = {
  props: { level: String, stats: Object },
  computed: {
    l() { return LEVEL[this.level || this.stats.level] || LEVEL.none; },
    pct() { return this.stats ? F.share(this.stats) : null; },
    about() { return this.stats && this.stats.byExcuse ? 'مع الغياب بعذر' : null; },
  },
  template: '<span class="badge" :class="l.cls" :title="about"><ic :name="l.icon"/>{{ l.label }}<b class="num" v-if="pct != null">{{ F.pct(pct) }}</b></span>',
};

/** A share as a thin bar with its number. */
export const Meter = {
  props: { value: Number, label: { type: String, default: 'نسبة الحضور' } },
  template: `
    <div class="meter" role="img" :aria-label="value == null ? label + ': لا توجد محاضرات بعد' : label + ' ' + value + '%'">
      <span class="meter-track"><i :style="{ width: (value || 0) + '%' }" :class="{ low: value != null && value < 75 }"></i></span>
      <b class="num">{{ F.pct(value) }}</b>
    </div>`,
};

/** How many students each absence level has, as one bar in parts. */
export const LevelsBar = {
  props: { levels: Object },
  data() { return { over: null }; },
  computed: {
    total() { return this.parts.reduce((n, p) => n + p.n, 0); },
    parts() {
      const l = this.levels || {};
      return [
        { id: 'ok', label: 'منتظم', n: l.ok || 0 },
        { id: 'notice', label: 'تنبيه', n: l.notice || 0 },
        { id: 'warn', label: 'إنذار', n: (l.first || 0) + (l.final || 0) },
        { id: 'fail', label: 'راسب بالغياب', n: l.fail || 0 },
      ];
    },
    shown() { return this.parts.filter((p) => p.n); },
  },
  methods: { share(p) { return this.total ? Math.round((p.n * 100) / this.total) : 0; } },
  template: `
    <div class="levels">
      <div class="levels-bar" v-if="total" role="img" :aria-label="parts.map((p) => p.label + ' ' + p.n).join('، ')">
        <span v-for="p in shown" :key="p.id" :class="['lv-' + p.id, { dim: over && over !== p.id }]" :style="{ flexGrow: p.n }" @pointerenter="over = p.id" @pointerleave="over = null">
          <b class="num" v-if="share(p) >= 9">{{ share(p) }}%</b>
        </span>
      </div>
      <div class="levels-bar none" v-else></div>
      <ul class="levels-key">
        <li v-for="p in parts" :key="p.id" :class="{ dim: over && over !== p.id }" @pointerenter="over = p.id" @pointerleave="over = null"><i :class="'lv-' + p.id"></i>{{ p.label }} <b class="num">{{ p.n }}</b></li>
      </ul>
    </div>`,
};

/** Attendance week after week (the first week on the right, like the registers); `shifts`: morning and evening apart. */
export const WeekChart = {
  props: { weeks: Array, shifts: Boolean, height: { type: Number, default: 210 } },
  data() { return { w: 640, at: null }; },
  mounted() {
    this.ro = new ResizeObserver((e) => { this.w = Math.max(260, Math.round(e[0].contentRect.width)); });
    this.ro.observe(this.$refs.box);
  },
  beforeUnmount() { this.ro.disconnect(); },
  computed: {
    series() {
      if (!this.shifts) return [{ id: 'all', label: 'نسبة الحضور', of: (w) => w.pct }];
      const s = [{ id: 'morning', label: 'الصباحي', of: (w) => w.morning.pct }, { id: 'evening', label: 'المسائي', of: (w) => w.evening.pct }];
      return s.filter((x) => this.weeks.some((w) => x.of(w) != null));
    },
    low() {
      const v = this.weeks.flatMap((w) => this.series.map((s) => s.of(w))).filter((x) => x != null);
      return Math.max(0, Math.min(50, Math.floor(Math.min(...v, 100) / 10) * 10 - 10));
    },
    ticks() { const step = this.low < 40 ? 25 : 10; return [0, 1, 2, 3, 4, 5, 6].map((i) => 100 - i * step).filter((t) => t >= this.low); },
    plot() { return { left: 14, right: 44, top: 14, bottom: 30, h: this.height }; },
    step() { return this.weeks.length > 1 ? (this.w - this.plot.left - this.plot.right - 16) / (this.weeks.length - 1) : 0; },
    lines() {
      return this.series.map((s) => {
        const pts = this.weeks.map((w, i) => ({ i, v: s.of(w), x: this.x(i), y: this.y(s.of(w) || 0) })).filter((p) => p.v != null);
        const d = pts.map((p, k) => `${k ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('');
        const base = this.y(this.low);
        return { ...s, pts, d, area: pts.length > 1 ? `${d}L${pts[pts.length - 1].x.toFixed(1)} ${base}L${pts[0].x.toFixed(1)} ${base}Z` : '', last: pts[pts.length - 1] };
      });
    },
    labels() {
      const every = Math.ceil(this.weeks.length / Math.max(2, Math.floor(this.w / 74)));
      return this.weeks.map((w, i) => ({ i, text: F.dayMonth(w.start), x: this.x(i) })).filter((l) => l.i % every === 0);
    },
    tip() {
      const w = this.at == null ? null : this.weeks[this.at];
      return w && { x: this.x(this.at), title: `أسبوع ${F.dayMonth(w.start)}`, sessions: F.lectures(w.sessions), rows: this.lines.map((l) => ({ id: l.id, label: l.label, v: l.of(w) })) };
    },
    summary() { const v = this.weeks.filter((w) => w.pct != null); return v.length ? `نسبة الحضور خلال ${v.length} أسبوعاً، آخرها ${v[v.length - 1].pct}%` : 'لا توجد محاضرات بعد'; },
  },
  methods: {
    x(i) { return this.w - this.plot.right - 8 - (this.weeks.length > 1 ? i * this.step : (this.w - this.plot.left - this.plot.right) / 2); },
    y(v) { const { top, bottom, h } = this.plot; return top + ((100 - v) / (100 - this.low)) * (h - top - bottom); },
    point(e) {
      const px = e.clientX - this.$refs.box.getBoundingClientRect().left;
      this.at = Math.max(0, Math.min(this.weeks.length - 1, this.step ? Math.round((this.w - this.plot.right - 8 - px) / this.step) : 0));
    },
    key(e) {
      const d = { ArrowLeft: 1, ArrowRight: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      this.at = Math.max(0, Math.min(this.weeks.length - 1, this.at == null ? (d > 0 ? 0 : this.weeks.length - 1) : this.at + d));
    },
  },
  template: `
    <figure class="chart">
      <ul class="chart-key" v-if="series.length > 1"><li v-for="s in series" :key="s.id"><i :class="'ln-' + s.id"></i>{{ s.label }}</li></ul>
      <div class="chart-box" ref="box" tabindex="0" role="group" :aria-label="summary + '. استعمل السهمين للتنقل بين الأسابيع'" @pointermove="point" @pointerdown="point" @pointerleave="at = null" @keydown="key" @blur="at = null">
        <svg :width="w" :height="height" :viewBox="'0 0 ' + w + ' ' + height" aria-hidden="true">
          <g class="grid"><template v-for="t in ticks" :key="t"><line :x1="plot.left" :x2="w - plot.right" :y1="y(t)" :y2="y(t)"/><text :x="w - plot.right + 8" :y="y(t) + 4" text-anchor="end" direction="rtl">{{ t }}%</text></template></g>
          <line v-if="tip" class="cross" :x1="tip.x" :x2="tip.x" :y1="plot.top" :y2="height - plot.bottom"/>
          <g v-for="l in lines" :key="l.id" :class="'ln-' + l.id">
            <path class="area" v-if="series.length === 1" :d="l.area"/>
            <path class="line" :d="l.d"/>
            <circle v-if="l.last" :cx="l.last.x" :cy="l.last.y" r="4.5"/>
            <circle v-if="tip && l.of(weeks[at]) != null" :cx="tip.x" :cy="y(l.of(weeks[at]))" r="5"/>
          </g>
          <g class="ticks"><text v-for="l in labels" :key="l.i" :x="l.x" :y="height - 9" text-anchor="middle">{{ l.text }}</text></g>
        </svg>
        <div class="chart-tip" v-if="tip" :style="{ left: Math.max(74, Math.min(w - 74, tip.x)) + 'px' }" aria-live="polite">
          <b>{{ tip.title }}</b>
          <span v-for="r in tip.rows" :key="r.id"><i :class="'ln-' + r.id"></i>{{ r.label }} <b class="num">{{ F.pct(r.v) }}</b></span>
          <small>{{ tip.sessions }}</small>
        </div>
      </div>
      <table class="sr-only"><caption>{{ summary }}</caption><thead><tr><th>الأسبوع</th><th v-for="s in series" :key="s.id">{{ s.label }}</th><th>المحاضرات</th></tr></thead>
        <tbody><tr v-for="w in weeks" :key="w.start"><td>{{ F.dayMonth(w.start) }}</td><td v-for="s in series" :key="s.id">{{ F.pct(s.of(w)) }}</td><td>{{ w.sessions }}</td></tr></tbody></table>
    </figure>`,
};

/** A page or a list with nothing in it yet: what it is for, and what to do. */
export const Empty = {
  props: { icon: String, title: String },
  template: '<div class="empty"><ic :name="icon"/><p class="empty-t">{{ title }}</p><p v-if="$slots.default"><slot/></p><div class="empty-do" v-if="$slots.do"><slot name="do"/></div></div>',
};
