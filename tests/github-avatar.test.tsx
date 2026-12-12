import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GithubAvatar } from '../src/components/GithubAvatar';

describe('GithubAvatar', () => {
  it('uses the GitHub avatar URL derived from the login', () => {
    const { container } = render(<GithubAvatar login="octocat" size={32} />);
    const image = container.querySelector('img');
    expect(image).not.toBeNull();
    expect(image).toHaveAttribute('src', 'https://github.com/octocat.png?size=64');
    expect(image).toHaveAttribute('width', '32');
    expect(image).toHaveAttribute('height', '32');
  });

  it('retries when the normalized login or requested image URL changes', () => {
    const { container, rerender } = render(<GithubAvatar login=" octocat " />);
    expect(container.querySelector('img')).toHaveAttribute('src', 'https://github.com/octocat.png?size=104');
    fireEvent.error(container.querySelector('img')!);
    rerender(<GithubAvatar login="another-user" />);
    expect(container.querySelector('img')).toHaveAttribute('src', 'https://github.com/another-user.png?size=104');
    fireEvent.error(container.querySelector('img')!);
    rerender(<GithubAvatar login="another-user" size={64} />);
    expect(container.querySelector('img')).toHaveAttribute('src', 'https://github.com/another-user.png?size=128');
  });

  it.each([undefined, null, ' ', '..', '/user', 'a/b'])('does not request an image for %s', (login) => {
    const { container } = render(<GithubAvatar login={login} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('span')).not.toBeEmptyDOMElement();
  });

  it('falls back to the login initial when the image fails', () => {
    const { container } = render(<GithubAvatar login="octocat" size={32} />);
    const image = container.querySelector('img');
    expect(image).not.toBeNull();
    fireEvent.error(image!);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('O');
  });
});
