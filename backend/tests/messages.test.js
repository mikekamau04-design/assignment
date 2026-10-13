'use strict';

/**
 * The branded emails: the AfriCart logo is embedded in the message (cid:), the
 * code is shown large, names are escaped, and every email has a plain-text
 * version and no remote images.
 */

const fs = require('node:fs');
const messages = require('../src/services/messages');

describe('verification email', () => {
  const msg = messages.codeEmail({
    fullName: 'Wanjiru <b>Njeri</b>',
    code: '482913',
    purpose: 'EMAIL_VERIFY',
    ttlMinutes: 15,
  });

  it('carries the embedded logo, the code and the brand', () => {
    expect(msg.subject).toBe('Verify your AfriCart email');
    expect(msg.html).toContain('src="cid:africart-logo@africart"');
    expect(msg.attachments).toEqual([
      expect.objectContaining({ cid: 'africart-logo@africart', filename: 'africart-logo.png' }),
    ]);
    expect(fs.existsSync(msg.attachments[0].path)).toBe(true);
    expect(msg.html).toContain('482913');
    expect(msg.html).toContain('Expires in 15 minutes');
    expect(msg.html).toContain('SHOP AFRICA, DELIVER HAPPINESS');
    expect(msg.html).toContain('mailto:africartafrica@gmail.com');
  });

  it('escapes names and has a plain-text version without HTML', () => {
    expect(msg.html).toContain('Hello Wanjiru,'); // first name only
    const evil = messages.codeEmail({
      fullName: '<script>x</script>',
      code: '111111',
      purpose: 'PASSWORD_RESET',
      ttlMinutes: 10,
    });
    expect(evil.html).not.toContain('<script>x');
    expect(evil.html).toContain('&lt;script&gt;');
    expect(evil.text).toContain('Use this code to reset your password: 111111');
    expect(msg.text).not.toMatch(/<(p|div|table|img)/i); // plain text, no markup
  });

  it('loads no remote images or scripts', () => {
    expect(msg.html).not.toMatch(/<img[^>]+src="https?:/);
    expect(msg.html).not.toMatch(/<script/i);
  });

  it('uses the same branded layout for vendor decisions', () => {
    const approved = messages.vendorApprovedEmail({ fullName: 'Achieng Otieno', shopName: 'Mama <Njeri>' });
    expect(approved.html).toContain('cid:africart-logo@africart');
    expect(approved.html).toContain('Mama &lt;Njeri&gt;');
    expect(approved.attachments).toHaveLength(1);
  });
});
