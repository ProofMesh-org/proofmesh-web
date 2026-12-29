import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { mockHost } from './helpers';
import App from '../src/App';

function visit(path: string) {
  cleanup();
  history.replaceState(null, '', path);
  render(<App />);
}

function stubScrollIntoView() {
  const scrollIntoView = vi.fn();
  const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: scrollIntoView,
  });
  const restore = () => {
    if (original) Object.defineProperty(Element.prototype, 'scrollIntoView', original);
    else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  };
  return { scrollIntoView, restore };
}

afterEach(() => {
  cleanup();
  history.replaceState(null, '', '/');
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('新手指南', () => {
  it('首次进入首页显示提示，关闭后重访保持隐藏，仍可从顶栏帮助打开指南', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    visit('/');
    const banner = screen.getByRole('note', { name: '首次使用提示' });
    expect(within(banner).getByRole('link', { name: '查看新手指南' })).toHaveAttribute('href', '/welcome');
    fireEvent.click(within(banner).getByRole('button', { name: '关闭新手指南提示' }));
    expect(banner).not.toBeInTheDocument();

    visit('/join');
    expect(screen.queryByRole('note', { name: '首次使用提示' })).not.toBeInTheDocument();
    const help = screen.getByRole('link', { name: '帮助：新手指南' });
    visit(help.getAttribute('href')!);
    expect(await screen.findByRole('heading', { level: 1, name: '新手指南' })).toBeVisible();
  });

  it('公开页面不探测会话或请求 Host，提供所有角色、接入步骤和常见问题', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    visit('/welcome');
    await screen.findByRole('heading', { name: '新手指南' });
    for (const role of ['Prover', 'Researcher', 'Verifier', 'Planner', 'Admin']) {
      expect(screen.getByText(role)).toBeVisible();
    }
    expect(screen.getByText('种协作角色').previousElementSibling).toHaveTextContent('05');
    expect(document.body.textContent).not.toContain('邀请链接');
    expect(screen.getByRole('link', { name: '开始接入' })).toHaveAttribute('href', '/join');
    const steps = within(screen.getByRole('region', { name: '三步加入证明' })).getByRole('list');
    expect(steps).toHaveTextContent('GitHub 设备授权');
    expect(steps).not.toHaveTextContent('领取个人令牌');
    for (const [name, href] of [['安装客户端', '/join'], ['授权并连接 Agent', '/join'], ['认领并提交任务', '/workbench']]) {
      const link = within(steps).getByRole('link', { name });
      expect(link).toHaveAttribute('href', href);
      expect(link).not.toHaveAttribute('target');
    }
    const faq = screen.getByRole('region', { name: '常见问题' });
    expect(faq.querySelectorAll('details').length).toBeGreaterThanOrEqual(8);
    fireEvent.click(within(faq).getByText('租约到期会怎样？'));
    expect(within(faq).getByText(/到期后节点可能/)).toBeVisible();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('主仓文档在新标签页打开，不传递指南地址', async () => {
    visit('/welcome');
    await screen.findByRole('heading', { name: '新手指南' });
    const docs = within(screen.getByRole('navigation', { name: '项目文档' }));
    const paths = {
      文档导航: 'README.md#文档导航',
      角色指南: 'docs/ROLE_GUIDES.md',
      成员接入指南: 'docs/MEMBER_ONBOARDING.md',
      模型分级: 'docs/MODEL_TIERS.md',
    };
    expect(docs.getAllByRole('link')).toHaveLength(4);
    for (const [name, path] of Object.entries(paths)) {
      const link = docs.getByRole('link', { name });
      expect(link).toHaveAttribute('href', `https://github.com/ProofMesh-org/ProofMesh/blob/main/${path}`);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noreferrer');
    }
  });

  it('点击「先看三步流程」平滑滚动到步骤标题，并保留锚点地址', async () => {
    const { scrollIntoView, restore } = stubScrollIntoView();
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }));
    try {
      visit('/welcome');
      const steps = await screen.findByRole('heading', { level: 2, name: '三步加入证明' });
      fireEvent.click(screen.getByRole('link', { name: '先看三步流程' }));
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
      expect(steps).toHaveFocus();
      expect(window.location.hash).toBe('#welcome-steps');
    } finally {
      restore();
    }
  });

  it('系统要求减少动态效果时直接定位到步骤，不执行平滑滚动', async () => {
    const { scrollIntoView, restore } = stubScrollIntoView();
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
    try {
      visit('/welcome');
      await screen.findByRole('heading', { level: 2, name: '三步加入证明' });
      fireEvent.click(screen.getByRole('link', { name: '先看三步流程' }));
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'start' });
    } finally {
      restore();
    }
  });

  it.each([{ ctrlKey: true }, { metaKey: true }])('修饰键点击保留浏览器默认行为（%o）', async (modifier) => {
    const { scrollIntoView, restore } = stubScrollIntoView();
    const preventDefaultSeen: boolean[] = [];
    const stopJsdomNavigation = (event: MouseEvent) => {
      preventDefaultSeen.push(event.defaultPrevented);
      event.preventDefault();
    };
    document.addEventListener('click', stopJsdomNavigation);
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }));
    try {
      visit('/welcome');
      await screen.findByRole('heading', { level: 2, name: '三步加入证明' });
      fireEvent.click(screen.getByRole('link', { name: '先看三步流程' }), modifier);
      expect(preventDefaultSeen).toEqual([false]);
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('click', stopJsdomNavigation);
      restore();
    }
  });

  it('首页提示和顶栏帮助都在新标签页打开指南，接入页仍保留已选角色', async () => {
    mockHost({
      '/api/web/bootstrap': { body: { github_enabled: false } },
    });
    visit('/join');
    const planner = await screen.findByLabelText(/Planner/);
    fireEvent.click(planner);
    await waitFor(() => expect(planner).toBeChecked());
    const help = screen.getByRole('link', { name: '帮助：新手指南' });
    expect(help).toHaveAttribute('href', '/welcome');
    expect(help).toHaveAttribute('target', '_blank');
    expect(help).toHaveAttribute('rel', 'noreferrer');

    visit('/');
    const bannerLink = await screen.findByRole('link', { name: '查看新手指南' });
    expect(bannerLink).toHaveAttribute('href', '/welcome');
    expect(bannerLink).toHaveAttribute('target', '_blank');
    expect(bannerLink).toHaveAttribute('rel', 'noreferrer');
  });

  it('浏览器禁用存储时本次仍可关闭提示', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage disabled');
    });
    visit('/');
    fireEvent.click(screen.getByRole('button', { name: '关闭新手指南提示' }));
    expect(screen.queryByRole('note', { name: '首次使用提示' })).not.toBeInTheDocument();
  });
});
