// Retour du focus à la fermeture d'une fenêtre (ui/modal.mjs), avec un DOM minimal simulé.
import test from "node:test";
import assert from "node:assert/strict";

class FakeClassList { constructor(el, names) { this.el = el; this.set = new Set(names); }
  contains(name) { return this.set.has(name); }
  add(name) { this.set.add(name); this.el.changed(); } remove(name) { this.set.delete(name); this.el.changed(); } }
class FakeElement {
  constructor(name, classes = [], parent = null) { this.name = name; this.parent = parent; this.classList = new FakeClassList(this, classes); this.isConnected = true; }
  contains(other) { for (let node = other; node; node = node.parent) if (node === this) return true; return false; }
  focus() { globalThis.document.activeElement = this; listeners.forEach((fn) => fn({ target: this })); }
  changed() { observers.forEach((o) => o.records.push({ target: this })); }
}
const listeners = [], observers = [];
globalThis.MutationObserver = class { constructor(cb) { this.cb = cb; this.records = []; observers.push(this); } observe() {} flush() { const r = this.records; this.records = []; if (r.length) this.cb(r); } };
const body = new FakeElement("body");
const button = new FakeElement("bouton"), modal = new FakeElement("fenêtre", ["modal", "hidden"]), field = new FakeElement("champ", [], modal);
globalThis.document = { body, activeElement: body };
const root = { querySelectorAll: () => [modal], addEventListener: (type, fn) => listeners.push(fn) };
const { initModalFocusReturn } = await import("../ui/modal.mjs");

test("fenêtre qui place le focus sur un champ dès l'ouverture : le focus revient au bouton d'origine", () => {
  initModalFocusReturn(root);
  button.focus();
  modal.classList.remove("hidden"); field.focus();   // ouverture + focus interne, avant l'observateur
  observers[0].flush();
  modal.classList.add("hidden"); observers[0].flush();
  assert.equal(document.activeElement, button);
});

test("si le code de la fenêtre a déjà placé le focus ailleurs, il n'est pas déplacé", () => {
  const other = new FakeElement("autre");
  button.focus(); modal.classList.remove("hidden"); observers[0].flush(); field.focus();
  modal.classList.add("hidden"); other.focus(); observers[0].flush();
  assert.equal(document.activeElement, other);
});
