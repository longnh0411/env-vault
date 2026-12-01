// OTP-style 6-digit input.

export function otpHtml(name, firstInputId) {
  const boxes = Array.from({ length: 6 }, (_, i) =>
    `<input class="otp-box" type="text" inputmode="numeric" maxlength="1" autocomplete="one-time-code" autofocus ${i === 0 && firstInputId ? `id="${firstInputId}"` : ''} />`
  ).join('');
  return `<div class="otp-row" data-otp="${name}">${boxes}</div>`;
}

export function otpValue(scope, name) {
  return Array.from(scope.querySelectorAll(`[data-otp="${name}"] .otp-box`)).map((b) => b.value).join('');
}

export function setOtpValue(scope, name, value) {
  scope.querySelectorAll(`[data-otp="${name}"] .otp-box`).forEach((b, i) => {
    b.value = value[i] ?? '';
  });
}

// digits auto-advance, backspace retreats, paste fills from the focused box
export function wireOtp(scope, onRowFull) {
  scope.querySelectorAll('.otp-row').forEach((row) => {
    const name = row.dataset.otp;
    const boxes = Array.from(row.querySelectorAll('.otp-box'));
    boxes.forEach((box, i) => {
      box.addEventListener('input', () => {
        box.value = box.value.replace(/\D/g, '').slice(-1);
        if (box.value && i < 5) { boxes[i + 1].focus(); boxes[i + 1].select(); }
        const v = otpValue(scope, name);
        if (v.length === 6 && onRowFull) { onRowFull(name, v); }
      });
      box.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !box.value && i > 0) { boxes[i - 1].focus(); e.preventDefault(); }
        else if (e.key === 'ArrowLeft' && i > 0) { boxes[i - 1].focus(); }
        else if (e.key === 'ArrowRight' && i < 5) { boxes[i + 1].focus(); }
      });
      box.addEventListener('paste', (e) => {
        const digits = (e.clipboardData.getData('text') ?? '').replace(/\D/g, '').slice(0, 6 - i);
        if (!digits) { return; }
        e.preventDefault();
        digits.split('').forEach((d, j) => { boxes[i + j].value = d; });
        boxes[Math.min(i + digits.length, 5)].focus();
        const v = otpValue(scope, name);
        if (v.length === 6 && onRowFull) { onRowFull(name, v); }
      });
      box.addEventListener('focus', () => box.select());
    });
  });
}
