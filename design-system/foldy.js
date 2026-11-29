/* global document, window, localStorage, setTimeout, clearTimeout, CustomEvent, HTMLElement */
/*
  Fold-y's small behaviours for plain HTML. Optional: every control looks right without it.
    Foldy.setTheme('light' | 'dark' | 'auto'), Foldy.theme()
    Foldy.toast(text, { onUndo })
    .fy-stepper[data-min][data-max]      − / + work; a "change" event carries the value;
                                         Foldy.setValue(stepper, n) sets one from a script
    [role=radiogroup], [role=tablist]   arrow keys, one Tab stop, click to choose ("change");
                                         no Home / End, as in Fold-y's radio.ts
    .fy-pill, .fy-chip[data-toggle]      click turns aria-pressed on and off
    [data-foldy-theme]                   a radio group whose options' data-value is a theme
*/
(function () {
  var KEY = 'foldy.theme';
  var root = document.documentElement;
  var media = window.matchMedia('(prefers-color-scheme: dark)');

  /* ---------- Theme ---------- */

  function stored() {
    try {
      return localStorage.getItem(KEY) || 'auto';
    } catch (e) {
      return 'auto';
    }
  }

  function apply(choice) {
    if (choice === 'light' || choice === 'dark') root.setAttribute('data-theme', choice);
    else root.removeAttribute('data-theme');
  }

  function setTheme(choice) {
    root.setAttribute('data-theming', 'on');
    apply(choice);
    setTimeout(function () {
      root.removeAttribute('data-theming');
    }, 500);
    try {
      localStorage.setItem(KEY, choice);
    } catch (e) {
      /* No storage (a private window, a blocked file:// page): the choice lasts this visit. */
    }
    document.querySelectorAll('[data-foldy-theme]').forEach(function (group) {
      choose(group, group.querySelector('[data-value="' + choice + '"]'), false);
    });
  }

  function theme() {
    return root.getAttribute('data-theme') || (media.matches ? 'dark' : 'light');
  }

  apply(stored());

  /* ---------- Toast: one at a time ---------- */

  var host = null;
  var timer;

  function toast(text, options) {
    var onUndo = options && options.onUndo;
    if (!host) {
      host = document.createElement('div');
      host.setAttribute('role', 'status');
      host.setAttribute('aria-live', 'polite');
    }
    // Inside an open modal dialog, or the page behind it would hide the toast.
    var modal = document.querySelector('dialog:modal');
    (modal || document.body).appendChild(host);
    clearTimeout(timer);
    host.textContent = '';
    var card = document.createElement('div');
    card.className = 'fy-toast';
    var words = document.createElement('span');
    words.textContent = text;
    card.appendChild(words);
    if (onUndo) {
      var undo = document.createElement('button');
      undo.type = 'button';
      undo.className = 'fy-toast__action';
      undo.textContent = 'Undo';
      undo.addEventListener('click', function () {
        dismiss(); // First, because undoing may show a toast of its own.
        onUndo();
      });
      card.appendChild(undo);
    }
    host.appendChild(card);
    timer = setTimeout(dismiss, 3400);
  }

  function dismiss() {
    clearTimeout(timer);
    if (host) host.textContent = '';
  }

  /* ---------- Steppers ---------- */

  var steppers = new WeakMap();

  function setValue(box, value) {
    var set = steppers.get(box);
    if (set) set(value);
  }

  function stepper(box) {
    var min = Number(box.dataset.min);
    var max = Number(box.dataset.max);
    var step = Number(box.dataset.step || 1);
    var buttons = box.querySelectorAll('.fy-stepper__btn');
    var shown = box.querySelector('.fy-stepper__value');
    var value = Number(box.dataset.value || (shown && parseFloat(shown.textContent)) || min);
    function draw() {
      box.dataset.value = String(value);
      if (shown) shown.textContent = value + (box.dataset.unit ? ' ' + box.dataset.unit : '');
      buttons[0].setAttribute('aria-disabled', String(value <= min));
      buttons[1].setAttribute('aria-disabled', String(value >= max));
      buttons[0].title = value <= min ? box.dataset.whyMin || '' : '';
      buttons[1].title = value >= max ? box.dataset.whyMax || '' : '';
    }
    function by(sign, why) {
      var next = Math.min(max, Math.max(min, value + sign * step));
      if (next === value) {
        if (why) toast(why);
        return;
      }
      value = next;
      draw();
      box.dispatchEvent(new CustomEvent('change', { bubbles: true, detail: value }));
    }
    if (buttons.length < 2) return;
    buttons[0].addEventListener('click', function () {
      by(-1, box.dataset.whyMin);
    });
    buttons[1].addEventListener('click', function () {
      by(1, box.dataset.whyMax);
    });
    steppers.set(box, function (next) {
      value = Math.min(max, Math.max(min, Number(next)));
      draw();
    });
    draw();
  }

  /* ---------- Radio groups and tab lists (as Fold-y's radio.ts) ---------- */

  function options(group) {
    return Array.prototype.filter.call(group.children, function (el) {
      return el.matches('.fy-segment__option, .fy-row, [role=radio], [role=tab]');
    });
  }

  function choose(group, option, announce) {
    if (!option) return;
    var state = group.getAttribute('role') === 'tablist' ? 'aria-selected' : 'aria-checked';
    options(group).forEach(function (el) {
      var on = el === option;
      el.setAttribute(state, String(on));
      el.tabIndex = on ? 0 : -1;
      var panel = el.getAttribute('aria-controls');
      if (state === 'aria-selected' && panel && document.getElementById(panel))
        document.getElementById(panel).hidden = !on;
    });
    if (announce) {
      var value = option.dataset.value || option.textContent.trim();
      group.dispatchEvent(new CustomEvent('change', { bubbles: true, detail: value }));
    }
  }

  function radioGroup(group) {
    var list = options(group);
    if (!list.length) return;
    var state = group.getAttribute('role') === 'tablist' ? 'aria-selected' : 'aria-checked';
    var chosen = list.filter(function (el) {
      return el.getAttribute(state) === 'true';
    })[0];
    if (group.hasAttribute('data-foldy-theme'))
      chosen = group.querySelector('[data-value="' + stored() + '"]') || chosen;
    choose(group, chosen || list[0], false);
    if (!chosen) list[0].setAttribute(state, 'false');
    list.forEach(function (el, i) {
      el.addEventListener('click', function () {
        choose(group, el, true);
      });
      el.addEventListener('keydown', function (event) {
        var k = event.key;
        var step =
          k === 'ArrowRight' || k === 'ArrowDown'
            ? 1
            : k === 'ArrowLeft' || k === 'ArrowUp'
              ? -1
              : 0;
        if (!step) return;
        event.preventDefault();
        var next = list[(i + step + list.length) % list.length];
        choose(group, next, true);
        if (next instanceof HTMLElement) next.focus();
      });
    });
    if (group.hasAttribute('data-foldy-theme'))
      group.addEventListener('change', function (event) {
        if (event.target === group) setTheme(event.detail);
      });
  }

  /* ---------- Start ---------- */

  function start() {
    document.querySelectorAll('.fy-stepper[data-min][data-max]').forEach(stepper);
    document.querySelectorAll('[role=radiogroup], [role=tablist]').forEach(radioGroup);
    document.addEventListener('click', function (event) {
      var button = event.target.closest && event.target.closest('.fy-pill, .fy-chip[data-toggle]');
      if (button)
        button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  window.Foldy = {
    setTheme: setTheme,
    theme: theme,
    toast: toast,
    dismissToast: dismiss,
    setValue: setValue,
  };
})();
