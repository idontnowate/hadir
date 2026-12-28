/* حاضر - صفحة الأستاذ والقسم (موقع يعمل حتى عند انقطاع الإنترنت) */
import './api.js';
import { S, F, STATUS, METHOD, LEVEL, SHIFT, api, toast, go, applyState, startHere } from './ui/store.js';
import { Icon, Modal, Stepper, Toggle, Field, Tabs, LevelTag, Meter, LevelsBar, WeekChart, Empty, dialog } from './ui/parts.js';
import { DOCS } from './ui/print.js';
import { AuthView } from './views/auth.js';
import { Shell } from './views/shell.js';

const { createApp } = Vue;

const Root = {
  components: { AuthView, Shell },
  directives: { dialog },
  data: () => ({ DOCS }),
  async mounted() {
    try {
      applyState(await api.call('app:bootstrap'));
      if (S.account) startHere();
    } catch (e) { if (e && e.message && e.code !== 'AUTH') toast(e.message, 'bad', 6000); }
    S.booting = false;
  },
  methods: {
    answer(v) { const c = S.confirm; S.confirm = null; if (c) c.resolve(v); },
  },
  template: `
  <div v-if="S.booting" class="boot"><div class="loader" role="status" aria-label="جارٍ الفتح"></div></div>
  <auth-view v-else-if="!S.account"/>
  <shell v-else/>
  <div class="overlay" v-if="S.confirm" @mousedown.self="answer(false)" style="z-index:70">
    <div class="modal" role="alertdialog" aria-modal="true" aria-labelledby="ask-title" aria-describedby="ask-text" tabindex="-1" v-dialog="() => answer(false)">
      <div class="modal-head"><ic class="modal-ic" :name="S.confirm.danger ? 'alert' : 'info'" :style="S.confirm.danger ? 'color:var(--bad)' : ''"/><h2 id="ask-title">{{ S.confirm.title }}</h2></div>
      <div class="modal-body"><p id="ask-text" style="white-space:pre-line">{{ S.confirm.message }}</p></div>
      <div class="modal-foot">
        <button class="btn" :class="S.confirm.danger ? 'danger' : 'primary'" :autofocus="!S.confirm.danger" @click="answer(true)">{{ S.confirm.okText }}</button>
        <button class="btn" :autofocus="S.confirm.danger" @click="answer(false)">{{ S.confirm.cancelText }}</button>
      </div>
    </div>
  </div>
  <div class="toasts" role="status" aria-live="polite">
    <div v-for="t in S.toasts" :key="t.id" class="toast" :class="t.kind"><ic :name="t.kind === 'bad' ? 'alert' : t.kind === 'ok' ? 'checkCircle' : 'info'"/><span>{{ t.text }}</span></div>
  </div>
  <teleport to="body"><div id="print" v-if="S.print" lang="ar" dir="rtl"><component :is="DOCS[S.print.kind]" :d="S.print.data"/></div></teleport>`,
};

const app = createApp(Root);
Object.assign(app.config.globalProperties, { S, F, STATUS, METHOD, LEVEL, SHIFT, go, Date, Math });
const parts = { ic: Icon, modal: Modal, stepper: Stepper, toggle: Toggle, field: Field, tabs: Tabs, 'level-tag': LevelTag, 'meter-bar': Meter, 'levels-bar': LevelsBar, 'week-chart': WeekChart, empty: Empty };
for (const [name, part] of Object.entries(parts)) app.component(name, part);
app.directive('dialog', dialog);
app.config.errorHandler = (err) => { console.error(err); toast('خطأ في الواجهة: ' + err.message, 'bad', 6000); };
app.mount('#app');
window.__hadir = { S, go };
