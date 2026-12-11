import { describe, expect, it } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DataTable, Pager, usePager, type PageSize } from '../src/components/Pager';

function Harness({ total, sizes }: { total: number; sizes?: PageSize[] }) {
  const pager = usePager(total, { defaultSize: 12, sizes });
  return (
    <div>
      <span data-testid="page">{pager.page}</span>
      <span data-testid="pages">{pager.totalPages}</span>
      <span data-testid="start">{pager.start}</span>
      <span data-testid="size">{pager.pageSize}</span>
      <Pager
        total={total}
        page={pager.page}
        pageSize={pager.pageSize}
        totalPages={pager.totalPages}
        visible={pager.visible}
        onPage={pager.setPage}
        onSize={pager.changeSize}
        sizes={sizes}
      />
    </div>
  );
}

describe('pagination', () => {
  it('hides the pager for small datasets but keeps the first page', () => {
    render(<Harness total={3} />);
    expect(screen.queryByRole('navigation', { name: '列表分页' })).toBeNull();
    expect(screen.getByTestId('page').textContent).toBe('1');
    expect(screen.getByTestId('pages').textContent).toBe('1');
  });

  it('slices by page and clamps the last page', () => {
    render(<Harness total={30} />);
    expect(screen.getByTestId('pages').textContent).toBe('3');
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(screen.getByTestId('page').textContent).toBe('2');
    expect(screen.getByTestId('start').textContent).toBe('12');
    fireEvent.click(screen.getByRole('button', { name: '末页' }));
    expect(screen.getByTestId('page').textContent).toBe('3');
    fireEvent.click(screen.getByRole('button', { name: '首页' }));
    expect(screen.getByTestId('page').textContent).toBe('1');
  });

  it('keeps the first visible row when the page size changes', () => {
    render(<Harness total={100} sizes={[12, 24, 48]} />);
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(screen.getByTestId('start').textContent).toBe('12');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '24' } });
    expect(screen.getByTestId('size').textContent).toBe('24');
    expect(screen.getByTestId('page').textContent).toBe('1');
  });

  it('supports the 全部 page size without a second page', () => {
    render(<Harness total={30} sizes={[12, 24, 'all']} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'all' } });
    expect(screen.getByTestId('size').textContent).toBe('all');
    expect(screen.getByTestId('pages').textContent).toBe('1');
    expect(screen.getByTestId('start').textContent).toBe('0');
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '末页' })).toBeDisabled();
  });
});

describe('DataTable', () => {
  it('renders a table-wrap, a scroll rail and the pager in order', () => {
    const rows = Array.from({ length: 20 }, (_, index) => [String(index), `node-${index}`]);
    const { container } = render(
      <DataTable id="live-members" columns={['序号', '节点']} rows={rows} />,
    );
    const wrap = container.querySelector('#live-members.table-wrap');
    expect(wrap).not.toBeNull();
    expect(wrap?.tagName).toBe('DIV');
    expect(wrap?.querySelectorAll('tbody tr').length).toBe(15);
    const rail = container.querySelector('.scroll-rail');
    const pager = container.querySelector('nav.pager');
    expect(rail).not.toBeNull();
    expect(container.querySelector('.scroll-hint')).toBeNull();
    expect(pager).not.toBeNull();
    expect(pager?.className).toBe('pager');
    // pager 必须排在 rail 之后，避免插到表格与滑轨之间。
    expect((wrap?.compareDocumentPosition(pager!) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((rail?.compareDocumentPosition(pager!) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the empty note without a table', () => {
    const { container } = render(<DataTable columns={['a']} rows={[]} empty="暂无记录" />);
    expect(container.querySelector('table')).toBeNull();
    expect(container.querySelector('p.note')?.textContent).toBe('暂无记录');
  });
});
