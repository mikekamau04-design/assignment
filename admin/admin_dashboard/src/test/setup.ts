import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => cleanup());

// "Wait until it appears" checks get 5 s instead of 1 s: pages render in a fraction of a
// second, but a busy machine (the API and apps running alongside) must not fail the tests.
configure({ asyncUtilTimeout: 5000 });

// jsdom has no <dialog> behaviour yet; the dashboard's modals only need open/close.
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
}
