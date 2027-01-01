import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { mockHost } from './helpers';
import App from '../src/App';
import { writeStoredToken } from '../src/core/session';

function visit(path: string) {
  cleanup();
  history.replaceState(null, '', path);
  render(<App />);
}

function expectSignupLink(container: HTMLElement) {
  const link = within(container).getByRole('link', { name: /注册 GitHub 账号.*新标签页/ });
  expect(link).toHaveAttribute('href', 'https://github.com/signup');
  expect(link).toHaveAttribute('target', '_blank');
  expect(link.getAttribute('rel')?.split(/\s+/)).toEqual(expect.arrayContaining(['noopener', 'noreferrer']));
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
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('新手指南', () => {
  it('首次进入首页显示提示，关闭后重访保持隐藏，仍可从顶栏帮助打开指南', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    visit('/');
    const banner = screen.getByRole('note', { name: '首次使用提示' });
    expect(within(banner).queryByRole('link', { name: /注册 GitHub/ })).not.toBeInTheDocument();
    expect(within(banner).getByRole('link', { name: '查看新手指南' })).toHaveAttribute('href', '/welcome');
    fireEvent.click(within(banner).getByRole('button', { name: '关闭新手指南提示' }));
    expect(banner).not.toBeInTheDocument();

    visit('/join');
    expect(screen.queryByRole('note', { name: '首次使用提示' })).not.toBeInTheDocument();
    const help = screen.getByRole('link', { name: '帮助：新手指南' });
    visit(help.getAttribute('href')!);
    expect(await screen.findByRole('heading', { level: 1, name: '新手指南' })).toBeVisible();
  });

  it('启用 GitHub 时引导访客先注册验证，关闭提示后仍可从原入口登录', async () => {
    const { calls } = mockHost({ '/api/web/bootstrap': { body: { github_enabled: true } } });
    visit('/');
    const login = await screen.findByRole('link', { name: 'GitHub 登录' });
    const banner = screen.getByRole('note', { name: '首次使用提示' });
    expectSignupLink(banner);
    expect(banner).toHaveTextContent(/注册 GitHub 账号.*验证.*GitHub 登录/);
    fireEvent.click(within(banner).getByRole('button', { name: '关闭新手指南提示' }));
    expect(banner).not.toBeInTheDocument();
    expect(login).toBeVisible();
    expect(login).toHaveAttribute('href', '/auth/github/start?next=%2Fauth%2Fgithub%2Faccount%23welcome');
    visit('/');
    await screen.findByRole('link', { name: 'GitHub 登录' });
    expect(screen.queryByRole('note', { name: '首次使用提示' })).not.toBeInTheDocument();
    expect(calls.some(({ path }) => path.startsWith('/auth/github/start'))).toBe(false);
  });

  it.each([
    { state: '已绑定', identity: { github_username: 'octo', github_bound: true }, name: /^octo$/ },
    { state: '待绑定', identity: { github_username: 'octo', github_bound: false }, name: /octo.*待绑定/ },
    { state: '令牌登录', identity: {}, name: /^ada$/, token: true },
  ])('$state 的用户不显示注册引导', async ({ identity, name, token }) => {
    if (token) writeStoredToken('pm-mock-user');
    mockHost({
      '/api/web/bootstrap': { body: { github_enabled: true, ...identity } },
      '/api/health': { body: { ok: true, member_id: 'ada', roles: ['prover'] } },
    });
    visit('/');
    await screen.findByRole('link', { name });
    const banner = screen.getByRole('note', { name: '首次使用提示' });
    expect(banner).not.toHaveTextContent(/注册 GitHub/);
    expect(within(banner).getByRole('link', { name: '查看新手指南' })).toBeVisible();
  });

  it('公开指南解释注册、授权超时和未绑定，返回当前站点首页再登录', async () => {
    vi.stubEnv('BASE_URL', '/team/');
    const { fetchMock } = mockHost({});
    visit('/team/welcome');
    const intro = await screen.findByRole('region', { name: '新手指南' });
    expectSignupLink(intro);
    expect(intro).toHaveTextContent(/邮箱验证.*已有账号/);
    expect(intro).toHaveTextContent(/同一浏览器.*GitHub 登录.*10 分钟.*重新登录/);
    expect(within(intro).getByRole('link', { name: 'ProofMesh 首页' })).toHaveAttribute('href', '/team/');
    expect(document.querySelector('a[href*="/auth/github/start"]')).toBeNull();
    const faq = within(screen.getByRole('region', { name: '常见问题' }));
    fireEvent.click(faq.getByText(/尚未绑定.*？$/));
    expect(faq.getByText(/开放注册.*管理员.*无需重复注册/)).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('公开页面不探测会话或请求 Host，提供所有角色、接入步骤和常见问题', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    visit('/welcome');
    await screen.findByRole('heading', { name: '新手指南' });
    for (const role of ['Prover', 'Verifier', 'Planner', 'Admin']) {
      expect(screen.getByText(role)).toBeVisible();
    }
    expect(screen.getByText('种协作角色').previousElementSibling).toHaveTextContent('04');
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
    await screen.findByRole('button', { name: '令牌登录' });
    expect(screen.queryByRole('link', { name: /注册 GitHub/ })).not.toBeInTheDocument();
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
