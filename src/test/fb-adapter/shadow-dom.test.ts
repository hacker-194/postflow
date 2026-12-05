import { describe, it, expect, beforeEach } from 'vitest';
import {
  createGroupFeedItemStrategy,
  createGroupLinkStrategy,
  createGroupNameStrategy,
  createPostAuthorStrategy,
  createPostImagesStrategy,
  createPostTextStrategy,
  createPostUrlStrategy,
} from '../../content/fb-adapter/strategies/shadow-dom';

/**
 * jsdom attaches no layout, so these tests only cover strategies whose acceptance
 * rules are text/href based (not offsetWidth).
 */
function mountShadowRoot(selector: string, html: string): Element {
  const host = document.createElement('div');
  host.id = 'host';
  document.body.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });
  const wrapper = document.createElement('div');
  wrapper.innerHTML = html;
  shadow.appendChild(wrapper);
  return wrapper.querySelector(selector) as Element;
}

describe('shadow-dom strategies extract data from shadow roots', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('returns post text as a string', () => {
    const el = mountShadowRoot(
      '[data-testid="post_message"]',
      '<div data-testid="post_message">  Hello from the shadow DOM  </div>'
    );
    const strategy = createPostTextStrategy();
    const text = strategy.select(document);
    expect(text).toBe('Hello from the shadow DOM');
    expect(typeof text).toBe('string');
    expect(strategy.validate(text as string)).toBe(true);
    expect(el.textContent).toContain('shadow DOM');
  });

  it('returns author name and url as an object', () => {
    mountShadowRoot('a', '<a href="https://facebook.com/user/1">Alice</a>');
    const strategy = createPostAuthorStrategy();
    const author = strategy.select(document);
    expect(author).toEqual({ name: 'Alice', url: 'https://facebook.com/user/1' });
    expect(strategy.validate(author as { name: string; url: string })).toBe(true);
  });

  it('returns a post url string', () => {
    mountShadowRoot('a', '<a href="https://facebook.com/groups/g/posts/123">post</a>');
    const strategy = createPostUrlStrategy();
    expect(strategy.select(document)).toBe('https://facebook.com/groups/g/posts/123');
  });

  it('returns an array of image urls instead of a single Element', () => {
    mountShadowRoot(
      'div',
      `<div>
         <img src="https://scontent.xx.fbcdn.net/v/photo-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg" />
         <img src="https://scontent.xx.fbcdn.net/v/profile-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.jpg" />
         <img src="https://scontent.xx.fbcdn.net/v/second-cccccccccccccccccccccccccccccccccccccccccccccccccccc.jpg" />
       </div>`
    );
    const strategy = createPostImagesStrategy();
    const images = strategy.select(document);
    expect(Array.isArray(images)).toBe(true);
    expect(images).toHaveLength(2);
    expect(images?.[0]).toContain('photo-');
    expect(strategy.validate(images as string[])).toBe(true);
  });

  it('returns group name and link strings', () => {
    mountShadowRoot(
      'div',
      '<div><a href="/groups/123456"> <strong>Shadow Group</strong> </a></div>'
    );
    const name = createGroupNameStrategy().select(document);
    const link = createGroupLinkStrategy().select(document);
    expect(name).toBe('Shadow Group');
    expect(link).toContain('/groups/123456');
  });

  it('returns feed items as an array of Elements', () => {
    mountShadowRoot(
      'div',
      '<div><div role="listitem">one</div><div role="listitem">two</div></div>'
    );
    const items = createGroupFeedItemStrategy().select(document);
    expect(Array.isArray(items)).toBe(true);
    expect(items).toHaveLength(2);
    expect(items?.[0]).toBeInstanceOf(Element);
  });

  it('returns null when the same selectors match nothing', () => {
    document.body.innerHTML = '<div>empty</div>';
    expect(createPostTextStrategy().select(document)).toBeNull();
    expect(createPostImagesStrategy().select(document)).toBeNull();
  });
});
