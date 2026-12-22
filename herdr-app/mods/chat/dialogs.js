// The open extension dialog (state.dialog), drawn as a card above the
// composer: select → option buttons, confirm → Yes / No, input / editor →
// a field and Submit. Esc cancels (main.js). Fields are made when the dialog
// first arrives (not in render): `DialogCard.sync` from the record handler.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import * as base from "gpui-base"; // ScrollHandle: Herdr 0.1.15+, so looked up, not imported
import { icon } from "./util.js";
import { prose } from "./rich.js";
import { boxPx, textPx } from "./sizes.js";

export class DialogCard {
  constructor(onChange, focusComposer) {
    this.onChange = onChange; // the field's text changed (the debug dump shows it)
    this.focusComposer = focusComposer;
    this.id = null;
    this.field = null;
    this.textDialog = false;
    this.sel = 0;
    this.scroll = null; // the select options' ScrollHandle, when Herdr has one
  }

  // After a key moved the highlight (main.js): scroll the list so its row is on screen. A click
  // doesn't: the user already scrolled to what they clicked.
  reveal() {
    this.scroll?.scroll_to_item(this.sel);
  }

  // Called with the current dialog whenever state changes (task/event context).
  sync(dialog) {
    if ((dialog?.id ?? null) === this.id) return false;
    const hadKeyboard = this.textDialog;
    this.field?.release?.();
    this.field = null;
    this.scroll?.release();
    this.scroll = dialog?.method === "select" ? base.ScrollHandle?.new() ?? null : null;
    this.id = dialog?.id ?? null;
    this.sel = 0;
    if (dialog?.method === "input") this.field = InputState.new({ placeholder: dialog.placeholder ?? "", value: dialog.prefill ?? "" });
    if (dialog?.method === "editor") {
      this.field = TextareaState.new({ placeholder: dialog.placeholder ?? "", value: dialog.prefill ?? "" });
      this.field.set_auto_grow(3, 12);
    }
    this.field?.on?.("change", (_e, cx) => this.onChange?.(cx));
    this.textDialog = dialog?.method === "input" || dialog?.method === "editor";
    if (this.textDialog) this.field.focus();
    else if (hadKeyboard) this.focusComposer();
    return true;
  }

  value() {
    return this.field?.value() ?? "";
  }

  // answer(kind, value, cx): kind "option" (value: its id) | "confirm" | "cancel" | "submit"
  view(d, pending, t, answer, c) {
    const btn = (id, label, primary, fn) => h_flex().id(id).h(boxPx(28)).px(12).items_center().rounded(7).cursor_pointer()
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(textPx(12.5)).font_medium()
      .hover((s) => s.opacity(0.88)).on_click(fn).child(label);
    let body;
    if (d.method === "select") {
      // The options scroll when they don't fit the chat; the hint stays under them.
      const options = v_flex().id(`dlg-options-${d.id}`).min_h(0).overflow_y_scroll().when(Boolean(this.scroll), (e) => e.track_scroll(this.scroll)).gap(4).children((d.options ?? []).map((o, i) => h_flex().id(`dlg-opt-${i}`).flex_none().min_h(boxPx(30)).px(10).py(5).gap(8).items_center()
        .rounded(7).border_1().border_color(i === this.sel ? t.accent : t.border).bg(t.background).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => answer("option", o.id, cx))
        .child(div().flex_none().w(boxPx(16)).text_size(textPx(11)).text_color(t.dim).child(i < 9 ? String(i + 1) : ""))
        .child(div().flex_1().min_w(0).text_size(textPx(12.5)).text_color(t.foreground).child(o.text))));
      body = v_flex().min_h(0).gap(4).child(options)
        .child(div().flex_none().text_size(textPx(11)).text_color(t.dim).child("↑↓ choose · Enter pick (with the composer empty)"));
    } else if (d.method === "confirm") {
      body = h_flex().gap(8).child(btn("dlg-yes", "Yes", this.sel === 0, (_e, cx) => answer("confirm", true, cx)))
        .child(btn("dlg-no", "No", this.sel === 1, (_e, cx) => answer("confirm", false, cx)))
        .child(div().text_size(textPx(11)).text_color(t.dim).child("↑↓ Enter"));
    } else {
      const field = d.method === "editor"
        ? Textarea.new(/** @type {TextareaState} */ (this.field)).w_full().px(8).py(6).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(textPx(12.5))
        : Input.new(/** @type {InputState} */ (this.field)).h(boxPx(30)).px(8).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(textPx(12.5));
      const wrap = div().id("dlg-field").key_context(d.method === "editor" ? "PiChatEditor" : "PiChatDialog")
        .on_action("pichat_dialog_enter", (_e, cx) => answer("submit", null, cx))
        .on_action("pichat_dialog_escape", (_e, cx) => answer("cancel", null, cx))
        .child(field);
      body = v_flex().gap(8).child(wrap)
        .child(h_flex().gap(8).child(btn("dlg-submit", "Submit", true, (_e, cx) => answer("submit", null, cx))));
    }
    const left = d.timeoutAt ? Math.max(0, Math.round((d.timeoutAt - Date.now()) / 1000)) : null;
    // A title can be a whole prompt (Pi's ctx.ui.select(title, …) often carries a
    // multi-line command): its first line heads the card, the rest scrolls, as
    // a long message does, so the card never outgrows the window and hides its
    // own options.
    const [head, ...rest] = String(d.title ?? "").split("\n");
    const more = rest.join("\n").trim();
    return v_flex().min_h(0).gap(8).p(12).rounded(10).border_1().border_color(t.blocked).bg(t.popover)
      .child(h_flex().flex_none().gap(8).items_center()
        .child(icon("alert", 13).text_color(t.blocked))
        .child(div().flex_1().min_w(0).text_size(textPx(13)).font_semibold().text_color(t.foreground).truncate().child(head))
        .when(pending > 1, (e) => e.child(div().text_size(textPx(11)).text_color(t.dim).child(`${pending - 1} more waiting`)))
        .when(left != null, (e) => e.child(div().text_size(textPx(11)).text_color(t.dim).child(`answers itself in ${left}s`)))
        .child(div().id("dlg-cancel").cursor_pointer().text_size(textPx(11)).text_color(t.dim).hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => answer("cancel", null, cx)).child("Esc")))
      .when(Boolean(more), (e) => e.child(div().id(`dlg-more-${d.id}`).max_h(240).overflow_y_scroll().px(10).py(6).rounded(8).bg(t.background)
        .font_family(c.mono).text_size(textPx(11.5)).text_color(t.muted).child(more)))
      .when(Boolean(d.message), (e) => e.child(div().id(`dlg-message-${d.id}`).max_h(160).overflow_y_scroll().text_size(textPx(12.5)).text_color(t.muted).child(prose(`dlg-message-md-${d.id}`, d.message, c.openLink))))
      .child(body);
  }
}
