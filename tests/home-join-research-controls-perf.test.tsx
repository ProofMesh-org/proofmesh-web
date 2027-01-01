import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider, useSession, writeStoredToken } from '../src/core/session';
import {
  ProjectKnowledgePanel,
  WorkActionControls,
  isBoundMember,
} from '../src/features/research/ProjectWorkbenchControls';
import { HomePage } from '../src/pages/HomePage';
import { JoinPage } from '../src/pages/JoinPage';
import { mockHost } from './helpers';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  delete window.__PROOFMESH_CONFIG__;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.__PROOFMESH_CONFIG__;
});

describe('Home, Join, and Research Workbench Controls render & parse isolation', () => {
  it('supports both SessionAccess and legacy roles shapes in isBoundMember and renders HomePage/JoinPage via useSessionAccess', async () => {
    expect(isBoundMember({ connected: true, memberId: 'Ada', verifierOnly: false })).toBe(true);
    expect(isBoundMember({ connected: true, memberId: 'Ada', verifierOnly: true })).toBe(false);
    expect(isBoundMember({ connected: true, memberId: 'Ada', roles: ['verifier'] })).toBe(false);
    expect(isBoundMember({ connected: true, memberId: 'Ada', roles: ['prover'] })).toBe(true);

    window.__PROOFMESH_CONFIG__ = {
      bootstrap: {
        github_enabled: true,
        github_username: null,
        github_bound: false,
        installer_origin: 'https://proofmesh.goldbach.tech',
      },
    };
    mockHost({
      '/api/cluster/live?public=1&view=online': { body: { online_members: 12 } },
    });

    render(
      <MemoryRouter initialEntries={['/join']}>
        <SessionProvider>
          <HomePage />
          <JoinPage />
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('一键接入向导')).toBeInTheDocument();
  });

  it('skips JSON.parse on non-JSON report keystrokes in WorkActionControls while still auto-extracting and resetting JSON summary fields', async () => {
    writeStoredToken('tok-ada');
    mockHost({
      '/api/web/bootstrap': {
        body: { github_enabled: false, github_username: null, github_bound: false, installer_origin: null },
      },
      '/api/health': {
        body: { ok: true, role: 'prover', roles: ['prover'], member_id: 'Ada' },
      },
    });

    render(
      <MemoryRouter>
        <SessionProvider>
          <WorkActionControls
            work={{
              project_id: 'alpha',
              work_id: 'probe-1',
              bench_id: 'parity-725',
              manifest_version: '0.1.0',
              manifest: null,
              kind: 'hypothesis_probe',
              status: 'LEASED',
              enabled: true,
              title: '探针 1',
              work_version: 1,
              lease_epoch: 2,
              holder_id: 'Ada',
              expires_at: null,
              spec: {},
              sources: [],
              events: [],
              delivery_id: null,
              verification_status: 'unverified',
            }}
            onUpdated={() => {}}
          />
        </SessionProvider>
      </MemoryRouter>,
    );

    const textarea = await screen.findByLabelText(/报告正文/);
    const parseSpy = vi.spyOn(JSON, 'parse');

    fireEvent.change(textarea, { target: { value: '# 实验结论\nN <= 1006 无反例' } });
    expect(parseSpy).not.toHaveBeenCalled();

    const sha = 'a'.repeat(64);
    fireEvent.change(textarea, {
      target: { value: JSON.stringify({ config_sha256: sha, proof_status: 'symbolic' }) },
    });
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('config_sha256（64 位小写十六进制）')).toHaveValue(sha);
    expect(screen.getByLabelText('证据等级（evidence_level）')).toHaveValue('symbolic');

    parseSpy.mockClear();
    fireEvent.change(textarea, { target: { value: '改为纯文本报告' } });
    expect(parseSpy).not.toHaveBeenCalled();
    expect(screen.getByLabelText('config_sha256（64 位小写十六进制）')).toHaveValue('');
    expect(screen.getByLabelText('证据等级（evidence_level）')).toHaveValue('numerical');
  });

  it('reloads ProjectKnowledgePanel and resets lookup on cross-tab cookie member switches without duplicate mount fetches', async () => {
    window.__PROOFMESH_CONFIG__ = {
      bootstrap: { github_enabled: true, github_username: 'ada', github_bound: true, installer_origin: null },
    };
    let activeMember: 'Ada' | 'Bob' = 'Ada';
    const { calls } = mockHost({
      '/api/health': () => ({
        body: { ok: true, role: 'planner', roles: ['planner'], member_id: activeMember },
      }),
      '/api/v4/projects/alpha/knowledge?limit=20': () => ({
        body:
          activeMember === 'Ada'
            ? {
                items: [
                  {
                    project_id: 'alpha',
                    entry_id: 'note-ada',
                    kind: 'barrier_note',
                    title: 'Ada 私有项目笔记',
                    content_preview: 'Ada preview',
                    tags: ['parity-725'],
                    metadata: {},
                    created_by: 'Ada',
                    created_at: 1700000000,
                  },
                ],
                next_after: null,
              }
            : { items: [], next_after: null },
      }),
      '/api/v4/projects/alpha/knowledge/note-ada': () => ({
        status: activeMember === 'Ada' ? 200 : 404,
        body:
          activeMember === 'Ada'
            ? {
                project_id: 'alpha',
                entry_id: 'note-ada',
                kind: 'barrier_note',
                title: 'Ada 私有项目笔记',
                content: 'Ada secret body',
                tags: ['parity-725'],
                metadata: {},
                created_by: 'Ada',
                created_at: 1700000000,
              }
            : { error: 'not_found' },
      }),
    });

    function CookieSwitcher() {
      const { refreshHealth } = useSession();
      return (
        <button type="button" onClick={refreshHealth}>
          刷新Cookie身份
        </button>
      );
    }

    render(
      <MemoryRouter>
        <SessionProvider>
          <CookieSwitcher />
          <ProjectKnowledgePanel projectId="alpha" />
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Ada 私有项目笔记')).toBeInTheDocument();
    expect(calls.filter((c) => c.path === '/api/v4/projects/alpha/knowledge?limit=20')).toHaveLength(1);

    fireEvent.change(screen.getByLabelText('检索知识库关键词'), { target: { value: 'note-ada' } });
    fireEvent.click(screen.getByRole('button', { name: '按 ID 查看' }));
    expect(await screen.findByText('Ada secret body')).toBeInTheDocument();

    activeMember = 'Bob';
    fireEvent.click(screen.getByRole('button', { name: '刷新Cookie身份' }));
    expect(await screen.findByText('暂无项目知识条目')).toBeInTheDocument();
    expect(screen.queryByText('Ada 私有项目笔记')).toBeNull();
    expect(screen.queryByText('Ada secret body')).toBeNull();
  });
});
