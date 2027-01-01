import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Badge,
  ConfirmProvider,
  DataTable,
  Modal,
  SiteNoticeBar,
  SubTabs,
  ToastProvider,
  subTabPanelProps,
  useConfirm,
  usePagination,
  useToast,
  type ConfirmOptions,
  type DataColumn,
  type SiteNotice,
} from '../src/components/ui';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('usePagination', () => {
  function PageProbe({ total }: { total: number }) {
    const pager = usePagination(total, 2);
    return (
      <>
        <span data-testid="page">{pager.page}</span>
        <button type="button" onClick={() => pager.setPage(99)}>
          last
        </button>
      </>
    );
  }

  it('clamps the current page when the dataset shrinks', async () => {
    const { rerender } = render(<PageProbe total={6} />);
    fireEvent.click(screen.getByText('last'));
    expect(screen.getByTestId('page')).toHaveTextContent('3');

    rerender(<PageProbe total={2} />);
    await waitFor(() => expect(screen.getByTestId('page')).toHaveTextContent('1'));
  });
});

describe('Badge', () => {
  it('renders a toned pill with an optional title', () => {
    render(
      <Badge tone="pit" title="需要复查">
        失败
      </Badge>,
    );
    const badge = screen.getByText('失败');
    expect(badge).toHaveClass('badge');
    expect(badge).toHaveAttribute('data-tone', 'pit');
    expect(badge).toHaveAttribute('title', '需要复查');
  });

  it('defaults to the muted tone', () => {
    render(<Badge>空闲</Badge>);
    expect(screen.getByText('空闲')).toHaveAttribute('data-tone', 'muted');
  });
});

describe('SubTabs', () => {
  type Id = 'open' | 'leased' | 'done';
  const tabs: Array<{ id: Id; label: string; count?: number }> = [
    { id: 'open', label: '开放', count: 1200 },
    { id: 'leased', label: '已租约' },
    { id: 'done', label: '已完成', count: 3 },
  ];

  function Harness() {
    const [value, setValue] = useState<Id>('open');
    return (
      <>
        <SubTabs tabs={tabs} value={value} onChange={setValue} label="节点状态" idPrefix="nodes" />
        <div {...subTabPanelProps('nodes', value)}>面板 {value}</div>
      </>
    );
  }

  it('exposes tablist semantics, counts and linked panels', () => {
    render(<Harness />);
    const list = screen.getByRole('tablist', { name: '节点状态' });
    const items = within(list).getAllByRole('tab');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveAttribute('aria-selected', 'true');
    expect(items[0]).toHaveAttribute('tabindex', '0');
    expect(items[1]).toHaveAttribute('tabindex', '-1');
    expect(items[0]).toHaveTextContent('1,200');
    expect(items[0]).toHaveAttribute('aria-controls', 'nodes-panel-open');
    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveAttribute('id', 'nodes-panel-open');
    expect(panel).toHaveAttribute('aria-labelledby', items[0].id);
  });

  it('moves selection and focus with arrow, Home and End keys', () => {
    render(<Harness />);
    const [open, leased, done] = screen.getAllByRole('tab');
    open.focus();

    fireEvent.keyDown(open, { key: 'ArrowRight' });
    expect(leased).toHaveAttribute('aria-selected', 'true');
    expect(leased).toHaveFocus();
    expect(leased).toHaveAttribute('tabindex', '0');
    expect(open).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(leased, { key: 'End' });
    expect(done).toHaveAttribute('aria-selected', 'true');
    expect(done).toHaveFocus();

    fireEvent.keyDown(done, { key: 'ArrowRight' });
    expect(open).toHaveAttribute('aria-selected', 'true');
    expect(open).toHaveFocus();

    fireEvent.keyDown(open, { key: 'ArrowLeft' });
    expect(done).toHaveFocus();

    fireEvent.keyDown(done, { key: 'Home' });
    expect(open).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveTextContent('面板 open');
  });

  it('selects on click', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('tab', { name: /已完成/ }));
    expect(screen.getByRole('tab', { name: /已完成/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('warns the owner before hover and focus reach an unselected tab', () => {
    const onPrefetch = vi.fn();
    render(
      <SubTabs tabs={tabs} value="open" onChange={() => {}} label="节点状态" idPrefix="nodes" onPrefetch={onPrefetch} />,
    );
    const done = screen.getByRole('tab', { name: /已完成/ });
    fireEvent.pointerEnter(done);
    fireEvent.focus(done);
    expect(onPrefetch.mock.calls.map(([id]) => id)).toEqual(['done', 'done']);
  });

  it('marks unselected 0-count tabs as muted with data-empty (#291)', () => {
    const withZero: Array<{ id: Id; label: string; count?: number }> = [
      { id: 'open', label: '开放', count: 5 },
      { id: 'done', label: '已完成', count: 0 },
    ];
    render(<SubTabs tabs={withZero} value="open" onChange={() => {}} label="节点状态" idPrefix="zero" />);
    expect(screen.getByRole('tab', { name: /已完成/ })).toHaveAttribute('data-empty', 'true');
    expect(screen.getByRole('tab', { name: /开放/ })).not.toHaveAttribute('data-empty');
  });
});

describe('DataTable', () => {
  interface Row {
    id: string;
    name: string;
    score: number;
  }
  const rows: Row[] = Array.from({ length: 45 }, (_, index) => ({
    id: `r${index + 1}`,
    name: `item ${index + 1}`,
    score: (index * 37) % 101,
  }));
  const columns: Array<DataColumn<Row>> = [
    { key: 'name', header: '名称', render: (row) => row.name, sortValue: (row) => row.name },
    { key: 'score', header: '得分', render: (row) => row.score, sortValue: (row) => row.score, align: 'right', mono: true },
    { key: 'id', header: '编号', render: (row) => row.id, hideOnMobile: true },
  ];

  const bodyRows = (container: HTMLElement) => Array.from(container.querySelectorAll('tbody tr'));
  const firstCell = (container: HTMLElement) => container.querySelector('tbody tr td')?.textContent;

  it('paginates with default 10 rows per page and accepts arbitrary valid page sizes via numeric input (#291)', () => {
    const { container } = render(<DataTable rows={rows} columns={columns} rowKey={(row) => row.id} caption="排行榜" />);
    expect(bodyRows(container)).toHaveLength(10);
    const status = container.querySelector('.pager-status');
    expect(status).toHaveTextContent('第 1 / 5 页 · 共 45 条');
    expect(screen.getByRole('button', { name: '上一页' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(status).toHaveTextContent('第 2 / 5 页 · 共 45 条');
    expect(firstCell(container)).toBe('item 11');

    // Arbitrary page size via numeric input (e.g. 15).
    const sizeInput = screen.getByLabelText('每页条数') as HTMLInputElement;
    expect(sizeInput.type).toBe('number');
    fireEvent.change(sizeInput, { target: { value: '15' } });
    expect(bodyRows(container)).toHaveLength(15);
    expect(status).toHaveTextContent('第 1 / 3 页 · 共 45 条');

    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(bodyRows(container)).toHaveLength(15);
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();

    fireEvent.change(sizeInput, { target: { value: '50' } });
    expect(bodyRows(container)).toHaveLength(45);
    expect(status).toHaveTextContent('第 1 / 1 页 · 共 45 条');

    // Out-of-range inputs clamp on blur/Enter, and empty restores the active size.
    fireEvent.change(sizeInput, { target: { value: '0' } });
    fireEvent.blur(sizeInput);
    expect(sizeInput.value).toBe('1');
    expect(bodyRows(container)).toHaveLength(1);
    expect(status).toHaveTextContent('第 1 / 45 页 · 共 45 条');

    fireEvent.change(sizeInput, { target: { value: '999' } });
    fireEvent.keyDown(sizeInput, { key: 'Enter' });
    expect(sizeInput.value).toBe('200');
    expect(bodyRows(container)).toHaveLength(45);

    fireEvent.change(sizeInput, { target: { value: '' } });
    fireEvent.blur(sizeInput);
    expect(sizeInput.value).toBe('200');
  });

  it('wraps the table in a focusable, labelled scroll region with classed cells', () => {
    const { container } = render(<DataTable rows={rows} columns={columns} rowKey={(row) => row.id} caption="排行榜" />);
    const region = screen.getByRole('region', { name: '排行榜' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region).toHaveClass('table-scroll');
    const cells = container.querySelectorAll('tbody tr:first-child td');
    expect(cells[0].className).toBe('');
    expect(cells[1]).toHaveClass('is-right', 'is-mono');
    expect(cells[2]).toHaveClass('hide-mobile');
  });

  it('filters case-insensitively, trims the query and resets to page 1', () => {
    const { container } = render(
      <DataTable rows={rows} columns={columns} rowKey={(row) => row.id} searchable searchPlaceholder="搜索名称" />,
    );
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(container.querySelector('.pager-status')).toHaveTextContent('第 2 / 5 页');

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索名称' }), { target: { value: '  ITEM 4 ' } });
    const names = bodyRows(container).map((row) => row.querySelector('td')?.textContent);
    expect(names).toEqual(['item 4', 'item 40', 'item 41', 'item 42', 'item 43', 'item 44', 'item 45']);
    expect(container.querySelector('.pager-status')).toHaveTextContent('第 1 / 1 页 · 共 7 条');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(screen.getByText('没有匹配的结果')).toBeInTheDocument();
    expect(container.querySelector('.pager')).toBeNull();
  });

  it('uses a custom searchText when given', () => {
    const { container } = render(
      <DataTable rows={rows} columns={columns} rowKey={(row) => row.id} searchable searchText={(row) => row.id} />,
    );
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'r45' } });
    expect(bodyRows(container)).toHaveLength(1);
    expect(firstCell(container)).toBe('item 45');
  });

  it('indexes searchText lazily once per dataset instead of re-evaluating every row on each keystroke', async () => {
    const largeRows: Row[] = Array.from({ length: 400 }, (_, index) => ({
      id: `task-${index + 1}`,
      name: `Module.${index + 1}`,
      score: index % 5,
    }));
    const searchText = vi.fn((row: Row) => `${row.id} ${row.name}`);
    const { container } = render(
      <DataTable rows={largeRows} columns={columns} rowKey={(row) => row.id} searchable searchText={searchText} />,
    );
    // Idle mount with empty query allocates zero search strings.
    expect(searchText).not.toHaveBeenCalled();

    const box = screen.getByRole('searchbox');
    fireEvent.change(box, { target: { value: 'task-' } });
    await waitFor(() => expect(searchText).toHaveBeenCalledTimes(largeRows.length));

    // Subsequent keystrokes reuse the memoized lowercase corpus (0 extra searchText calls).
    fireEvent.change(box, { target: { value: 'task-39' } });
    fireEvent.change(box, { target: { value: 'task-399' } });
    await waitFor(() => expect(bodyRows(container)).toHaveLength(1));
    expect(firstCell(container)).toBe('Module.399');
    expect(searchText).toHaveBeenCalledTimes(largeRows.length);
  });

  it('sorts by a column header and exposes aria-sort', () => {
    const { container } = render(<DataTable rows={rows} columns={columns} rowKey={(row) => row.id} pageSize={0} />);
    expect(container.querySelector('.pager')).toBeNull();
    expect(bodyRows(container)).toHaveLength(45);

    const scoreButton = screen.getByRole('button', { name: /得分/ });
    const header = scoreButton.closest('th');
    expect(header).not.toHaveAttribute('aria-sort');

    fireEvent.click(scoreButton);
    expect(header).toHaveAttribute('aria-sort', 'ascending');
    const ascending = bodyRows(container).map((row) => Number(row.querySelectorAll('td')[1].textContent));
    expect(ascending).toEqual([...ascending].sort((a, b) => a - b));

    fireEvent.click(scoreButton);
    expect(header).toHaveAttribute('aria-sort', 'descending');
    expect(Number(bodyRows(container)[0].querySelectorAll('td')[1].textContent)).toBe(Math.max(...ascending));

    fireEvent.click(scoreButton);
    expect(header).not.toHaveAttribute('aria-sort');
    expect(firstCell(container)).toBe('item 1');

    fireEvent.click(screen.getByRole('button', { name: /名称/ }));
    expect(firstCell(container)).toBe('item 1');
    expect(bodyRows(container)[1].querySelector('td')?.textContent).toBe('item 2');
  });

  it('shows an empty state and loading skeleton', () => {
    const { container, rerender } = render(<DataTable rows={[]} columns={columns} rowKey={(row) => row.id} />);
    expect(screen.getByText('暂无数据')).toBeInTheDocument();

    rerender(<DataTable rows={[]} columns={columns} rowKey={(row) => row.id} empty="还没有提交" />);
    expect(screen.getByText('还没有提交')).toBeInTheDocument();

    rerender(<DataTable rows={rows} columns={columns} rowKey={(row) => row.id} loading />);
    expect(container.querySelector('table')).toHaveAttribute('aria-busy', 'true');
    expect(container.querySelectorAll('tbody .skeleton-line').length).toBeGreaterThan(0);
    expect(screen.getByText('加载中…')).toBeInTheDocument();
  });

  it('clamps the page when rows shrink', () => {
    const { container, rerender } = render(<DataTable rows={rows} columns={columns} rowKey={(row) => row.id} />);
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    rerender(<DataTable rows={rows.slice(0, 10)} columns={columns} rowKey={(row) => row.id} />);
    expect(container.querySelector('.pager-status')).toHaveTextContent('第 1 / 1 页 · 共 10 条');
    expect(bodyRows(container)).toHaveLength(10);
  });

  it('activates rows by click and keyboard', () => {
    const onRowClick = vi.fn();
    const { container } = render(
      <DataTable rows={rows.slice(0, 3)} columns={columns} rowKey={(row) => row.id} onRowClick={onRowClick} toolbar={<span>工具</span>} />,
    );
    expect(screen.getByText('工具')).toBeInTheDocument();
    const [first, second] = bodyRows(container);
    fireEvent.click(first);
    expect(onRowClick).toHaveBeenLastCalledWith(rows[0]);
    fireEvent.keyDown(second, { key: 'Enter' });
    expect(onRowClick).toHaveBeenLastCalledWith(rows[1]);
    expect(second).toHaveAttribute('tabindex', '0');
  });
});

describe('Modal', () => {
  function Harness({ withInitialFocus = false }: { withInitialFocus?: boolean }) {
    const [open, setOpen] = useState(false);
    const saveRef = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          打开设置
        </button>
        <Modal
          open={open}
          onClose={() => setOpen(false)}
          title="节点设置"
          initialFocusRef={withInitialFocus ? saveRef : undefined}
          footer={
            <button ref={saveRef} type="button">
              保存
            </button>
          }
        >
          <label>
            名称
            <input />
          </label>
        </Modal>
      </>
    );
  }

  const openDialog = () => {
    const opener = screen.getByRole('button', { name: '打开设置' });
    opener.focus();
    fireEvent.click(opener);
    return opener;
  };

  it('renders an accessible dialog in a portal and moves focus inside', () => {
    const { container } = render(<Harness />);
    expect(screen.queryByRole('dialog')).toBeNull();
    openDialog();
    const dialog = screen.getByRole('dialog', { name: '节点设置' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(container.contains(dialog)).toBe(false);
    expect(document.body.contains(dialog)).toBe(true);
    expect(screen.getByRole('textbox', { name: '名称' })).toHaveFocus();
    expect(document.body.style.overflow).toBe('hidden');
  });

  it('honours initialFocusRef', () => {
    render(<Harness withInitialFocus />);
    openDialog();
    expect(screen.getByRole('button', { name: '保存' })).toHaveFocus();
  });

  it('traps Tab focus inside the dialog', () => {
    render(<Harness />);
    openDialog();
    const dialog = screen.getByRole('dialog');
    const close = within(dialog).getByRole('button', { name: '关闭' });
    const save = within(dialog).getByRole('button', { name: '保存' });

    save.focus();
    fireEvent.keyDown(save, { key: 'Tab' });
    expect(close).toHaveFocus();

    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(save).toHaveFocus();
  });

  it('closes on Escape and restores focus and scroll', () => {
    render(<Harness />);
    const opener = openDialog();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
    expect(document.body.style.overflow).toBe('');
  });

  it('closes on backdrop click and the close button, not on clicks inside', () => {
    render(<Harness />);
    openDialog();
    const dialog = screen.getByRole('dialog');
    fireEvent.mouseDown(dialog);
    fireEvent.click(dialog);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    const backdrop = dialog.parentElement as HTMLElement;
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(screen.queryByRole('dialog')).toBeNull();

    openDialog();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('useConfirm', () => {
  function Asker({ options }: { options: ConfirmOptions }) {
    const confirm = useConfirm();
    const [result, setResult] = useState('未回答');
    return (
      <>
        <button type="button" onClick={() => void confirm(options).then((value) => setResult(String(value)))}>
          询问
        </button>
        <output>{result}</output>
      </>
    );
  }

  const renderAsker = (options: ConfirmOptions) =>
    render(
      <ConfirmProvider>
        <Asker options={options} />
      </ConfirmProvider>,
    );

  it('resolves true when confirmed and false when cancelled or dismissed', async () => {
    renderAsker({ title: '释放租约？', body: '节点会回到开放队列。', confirmLabel: '释放' });

    fireEvent.click(screen.getByRole('button', { name: '询问' }));
    const dialog = screen.getByRole('dialog', { name: '释放租约？' });
    expect(dialog).toHaveTextContent('节点会回到开放队列。');
    expect(screen.getByRole('button', { name: '释放' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '释放' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('true'));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '询问' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('false'));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '询问' }));
    fireEvent.click(screen.getByRole('button', { name: '释放' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('true'));

    fireEvent.click(screen.getByRole('button', { name: '询问' }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('false'));
  });

  it('uses the pit-toned danger button and focuses cancel first', () => {
    renderAsker({ title: '删除任务？', tone: 'danger', confirmLabel: '删除' });
    fireEvent.click(screen.getByRole('button', { name: '询问' }));
    expect(screen.getByRole('button', { name: '删除' })).toHaveClass('button-danger');
    expect(screen.getByRole('button', { name: '取消' })).toHaveFocus();
  });

  it('throws outside the provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Asker options={{ title: 'x' }} />)).toThrow(/ConfirmProvider/);
  });
});

describe('Toast', () => {
  function Trigger({ message, tone, duration }: { message: string; tone?: 'info' | 'success' | 'error'; duration?: number }) {
    const toast = useToast();
    return (
      <button type="button" onClick={() => toast.show(message, { tone, duration })}>
        通知
      </button>
    );
  }

  it('shows a polite status toast that auto-dismisses after 5000ms', () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <Trigger message="已保存设置" tone="success" />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '通知' }));
    const toast = screen.getByRole('status');
    expect(toast).toHaveTextContent('已保存设置');
    expect(toast).toHaveAttribute('aria-live', 'polite');
    expect(toast).toHaveAttribute('data-tone', 'success');

    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(screen.getByText('已保存设置')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText('已保存设置')).toBeNull();
  });

  it('keeps errors as role=alert until dismissed by default', () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <Trigger message="提交失败" tone="error" />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '通知' }));
    expect(screen.getByRole('alert')).toHaveTextContent('提交失败');
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /关闭提示/ }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stacks several toasts', () => {
    render(
      <ToastProvider>
        <Trigger message="第一条" />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '通知' }));
    fireEvent.click(screen.getByRole('button', { name: '通知' }));
    expect(screen.getAllByRole('status')).toHaveLength(2);
    expect(document.querySelector('.toast-stack')).not.toBeNull();
  });

  function ShowButton({ label, message, tone }: { label: string; message: string; tone?: 'info' | 'success' | 'error' }) {
    const toast = useToast();
    return (
      <button type="button" onClick={() => toast.show(message, { tone })}>
        {label}
      </button>
    );
  }

  it('never evicts a newly shown error when the stack is full', () => {
    render(
      <ToastProvider>
        <ShowButton label="普通" message="普通提示" />
        <ShowButton label="错误" message="保存失败" tone="error" />
      </ToastProvider>,
    );
    const normal = screen.getByRole('button', { name: '普通' });
    for (let i = 0; i < 4; i += 1) fireEvent.click(normal);
    expect(screen.getAllByRole('status')).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: '错误' }));
    expect(screen.getByRole('alert')).toHaveTextContent('保存失败');
    expect(screen.getAllByRole('status')).toHaveLength(3);
  });

  it('evicts the oldest non-error toast before any persistent error', () => {
    render(
      <ToastProvider>
        <ShowButton label="普通" message="普通提示" />
        <ShowButton label="错误" message="保存失败" tone="error" />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '错误' }));
    const normal = screen.getByRole('button', { name: '普通' });
    for (let i = 0; i < 4; i += 1) fireEvent.click(normal);
    expect(screen.getByRole('alert')).toHaveTextContent('保存失败');
    expect(screen.getAllByRole('status')).toHaveLength(3);
  });

  it('evicts the oldest error only when every toast is an error', () => {
    render(
      <ToastProvider>
        <ShowButton label="一" message="错误一" tone="error" />
        <ShowButton label="二" message="错误二" tone="error" />
        <ShowButton label="三" message="错误三" tone="error" />
        <ShowButton label="四" message="错误四" tone="error" />
        <ShowButton label="五" message="错误五" tone="error" />
      </ToastProvider>,
    );
    for (const label of ['一', '二', '三', '四']) fireEvent.click(screen.getByRole('button', { name: label }));
    expect(screen.getAllByRole('alert')).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: '五' }));
    expect(screen.getAllByRole('alert')).toHaveLength(4);
    expect(screen.queryByText('错误一')).toBeNull();
    expect(screen.getByText('错误五')).toBeInTheDocument();
  });

  it('stays paused until both hover and focus have left', () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <Trigger message="悬停与焦点" tone="success" duration={1000} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '通知' }));
    const toast = screen.getByRole('status');
    const close = screen.getByRole('button', { name: /关闭提示/ });

    fireEvent.mouseEnter(toast);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByText('悬停与焦点')).toBeInTheDocument();

    fireEvent.focusIn(close);
    fireEvent.mouseLeave(toast);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByText('悬停与焦点')).toBeInTheDocument();

    fireEvent.focusOut(close, { relatedTarget: document.body });
    act(() => {
      vi.advanceTimersByTime(999);
    });
    expect(screen.getByText('悬停与焦点')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText('悬停与焦点')).toBeNull();
  });

  it('throws a clear error outside the provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Trigger message="x" />)).toThrow(/ToastProvider/);
  });
});

describe('SiteNoticeBar', () => {
  const notices = [
    { id: 7, body: '今晚 23:00 维护\n预计 30 分钟', level: 'warning' },
    { id: 'n2', body: '<b>新版本</b> 已上线', level: 'info' },
    { body: '验证节点异常', level: 'critical' },
    { id: 10, body: '第四条补充公告', level: 'info' },
  ];
  const storageKey = 'proofmesh_dismissed_notices_v2';
  const readKey = 'proofmesh_read_notices_v1';

  function renderBar(list: SiteNotice[] = notices, path = '/') {
    return render(
      <MemoryRouter initialEntries={[path]}>
        <SiteNoticeBar notices={list} />
      </MemoryRouter>,
    );
  }

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  it('shows three unread notices as a layered stack with only the front card interactive', () => {
    const { container } = renderBar();
    const region = screen.getByRole('region', { name: '站点公告' });
    const layers = Array.from(region.querySelectorAll<HTMLElement>('.notice-layer'));
    expect(layers).toHaveLength(3);
    expect(layers.map((layer) => layer.getAttribute('data-depth'))).toEqual(['0', '1', '2']);
    expect(layers.map((layer) => layer.getAttribute('aria-hidden'))).toEqual([null, 'true', 'true']);
    expect(layers[0].querySelector('.notice-bar')).toHaveAttribute('data-level', 'critical');
    expect(layers[0]).toHaveTextContent('验证节点异常');
    expect(region.querySelector('.notice-stack')).toHaveAttribute('data-count', '3');
    expect(within(layers[0]).getByRole('link', { name: '查看公告详情：验证节点异常' })).toBeInTheDocument();
    expect(region.querySelectorAll('.notice-bar-more')).toHaveLength(1);
    expect(region.querySelectorAll('.notice-bar-close')).toHaveLength(1);
    expect(within(region).queryByText(/还有/)).toBeNull();
    expect(container.querySelector('b')).toBeNull();
  });

  it('renders notice markup as plain text', () => {
    const { container } = renderBar([notices[1]]);
    expect(screen.getByText('<b>新版本</b> 已上线')).toBeInTheDocument();
    expect(container.querySelector('b')).toBeNull();
  });

  it('maps legacy level names', () => {
    for (const [level, expected] of [['warn', 'warning'], ['bad', 'critical'], ['error', 'critical'], [undefined, 'info']] as const) {
      const { unmount } = renderBar([{ id: 1, body: 'a', level }]);
      expect(document.querySelector('.notice-bar')).toHaveAttribute('data-level', expected);
      unmount();
    }
  });

  it('links the visible notice to its detail page with a context-specific name', () => {
    renderBar();
    const link = screen.getByRole('link', { name: '查看公告详情：验证节点异常' });
    expect(link).toHaveAttribute('href', `/notices/${encodeURIComponent('body-验证节点异常')}`);
    expect(screen.getByRole('button', { name: '关闭公告：验证节点异常' })).toBeInTheDocument();
  });

  it('persists a dismissal across reloads and pulls the fourth notice into the stack', () => {
    const { unmount } = renderBar();
    fireEvent.click(screen.getByRole('button', { name: '关闭公告：验证节点异常' }));
    expect(screen.queryByText('验证节点异常')).toBeNull();
    expect(screen.getByText(/今晚 23:00 维护/)).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(storageKey) ?? '[]')).toEqual(['body:验证节点异常']);
    expect(JSON.parse(localStorage.getItem(readKey) ?? '[]')).toContain('body:验证节点异常');
    expect(document.querySelectorAll('.notice-layer')).toHaveLength(3);
    expect(screen.getByText('第四条补充公告')).toBeInTheDocument();
    unmount();

    renderBar();
    expect(screen.queryByText('验证节点异常')).toBeNull();
    expect(screen.getByText(/今晚 23:00 维护/)).toBeInTheDocument();
    expect(document.querySelector('.notice-layer')).toHaveTextContent('今晚 23:00 维护');
  });

  it('marks a viewed notice as read, removes it from the top, and pulls the fourth notice in', () => {
    const { unmount } = renderBar();
    fireEvent.click(screen.getByRole('link', { name: '查看公告详情：验证节点异常' }));
    expect(JSON.parse(localStorage.getItem(readKey) ?? '[]')).toContain('body:验证节点异常');
    unmount();

    renderBar();
    expect(screen.queryByText('验证节点异常')).toBeNull();
    expect(screen.getByText(/今晚 23:00 维护/)).toBeInTheDocument();
    expect(document.querySelectorAll('.notice-layer')).toHaveLength(3);
    expect(screen.getByText('第四条补充公告')).toBeInTheDocument();
  });

  it('does not repeat notices on the notice index route', () => {
    const { container } = renderBar(notices, '/notices');
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when every notice is hidden or empty', () => {
    localStorage.setItem(storageKey, JSON.stringify(['id:7']));
    const { container } = renderBar([{ id: 7, body: 'x' }, { id: 8, body: '   ' }]);
    expect(container).toBeEmptyDOMElement();
    const { container: none } = renderBar([]);
    expect(none).toBeEmptyDOMElement();
  });

  it('tolerates disabled storage and still hides the notice for this visit', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    renderBar([notices[1]]);
    fireEvent.click(screen.getByRole('button', { name: '关闭公告：<b>新版本</b> 已上线' }));
    expect(screen.queryByRole('region', { name: '站点公告' })).toBeNull();
  });

  it('keeps a dismissal in memory when reads work but writes fail', () => {
    const quotaNotice = { id: 999, body: '配额已满时的公告', level: 'info' as const };
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    const { unmount } = renderBar([quotaNotice]);
    fireEvent.click(screen.getByRole('button', { name: '关闭公告：配额已满时的公告' }));
    expect(screen.queryByRole('region', { name: '站点公告' })).toBeNull();
    unmount();

    // Re-reading storage succeeds (empty), but reads merge the in-memory fallback.
    renderBar([quotaNotice]);
    expect(screen.queryByRole('region', { name: '站点公告' })).toBeNull();
  });
});
