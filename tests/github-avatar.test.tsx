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

  it('falls back to the login initial when the image fails', () => {
    const { container } = render(<GithubAvatar login="octocat" size={32} />);
    const image = container.querySelector('img');
    expect(image).not.toBeNull();
    fireEvent.error(image!);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('O');
  });
});
