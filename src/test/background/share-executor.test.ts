import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SHARE_SETTINGS } from '../../shared/constants';
import { performShareAutomation } from '../../background/share-executor';

describe('performShareAutomation', () => {
  let postClicked: boolean;

  function dispatchClick(element: HTMLElement): void {
    element.click = () => element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }

  beforeEach(() => {
    document.body.innerHTML = '';
    postClicked = false;
    Object.defineProperties(HTMLElement.prototype, {
      offsetWidth: { configurable: true, get: () => 100 },
      offsetHeight: { configurable: true, get: () => 24 },
    });
    vi.spyOn(window, 'confirm').mockReturnValue(false);

    const shareButton = document.createElement('div');
    shareButton.setAttribute('role', 'button');
    shareButton.textContent = 'Share';
    dispatchClick(shareButton);
    shareButton.addEventListener('click', () => {
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.innerHTML = '<span>Share</span><span>Group</span>';
      const groupDestination = dialog.querySelector('span:last-child');
      if (groupDestination instanceof HTMLElement) {
        dispatchClick(groupDestination);
        groupDestination.addEventListener('click', () => {
          const input = document.createElement('input');
          input.setAttribute('role', 'combobox');
          input.addEventListener('input', () => {
            dialog.innerHTML = '<div role="option">Test group</div>';
            const groupOption = dialog.querySelector('[role="option"]');
            if (groupOption instanceof HTMLElement) {
              dispatchClick(groupOption);
              groupOption.addEventListener('click', () => {
                const postButton = document.createElement('button');
                postButton.textContent = 'Post';
                dispatchClick(postButton);
                postButton.addEventListener('click', () => {
                  postClicked = true;
                  dialog.remove();
                });
                dialog.append(postButton);
              });
            }
          });
          dialog.replaceChildren(input);
        });
      }
      document.body.append(dialog);
    });
    document.body.append(shareButton);
  });

  afterEach(() => vi.restoreAllMocks());

  it('does not click Facebook Post when the user declines confirmation', () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 2000));
    const result = performShareAutomation('g1', 'Test group', DEFAULT_SHARE_SETTINGS, true);

    expect(window.confirm).toHaveBeenCalledWith(
      'Post this to "Test group" now? Cancel skips only this group.'
    );
    expect(postClicked).toBe(false);
    expect(result).toEqual({
      success: false,
      cancelled: true,
      error: 'Posting cancelled by user',
    });
  });

  it('fails instead of posting when the requested caption field is unavailable', () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 2000));
    const result = performShareAutomation(
      'g1',
      'Test group',
      { ...DEFAULT_SHARE_SETTINGS, caption: 'Caption that must be included' },
      true
    );

    expect(result).toEqual({ success: false, error: 'Caption input not found' });
    expect(window.confirm).not.toHaveBeenCalled();
    expect(postClicked).toBe(false);
  });

  it('fails instead of posting when the requested first-comment field is unavailable', () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 2000));
    const result = performShareAutomation(
      'g1',
      'Test group',
      { ...DEFAULT_SHARE_SETTINGS, firstComment: 'Comment that must be included' },
      true
    );

    expect(result).toEqual({ success: false, error: 'First comment input not found' });
    expect(window.confirm).not.toHaveBeenCalled();
    expect(postClicked).toBe(false);
  });
});
