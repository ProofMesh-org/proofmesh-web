// Run against a trusted local ProofMesh checkout, without editing it or
// starting a network service. Use a separate target directory for repeated
// builds via CARGO_TARGET_DIR. The default temporary target is removed.
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { routeCases } from '../tests/host-route-cases.mjs';

if (!process.argv[2]) throw new Error('Usage: node scripts/check_native_routes.mjs /path/to/ProofMesh');
const host = resolve(process.argv[2]);
const temp = mkdtempSync(join(tmpdir(), 'pm-route-test-'));
try {
  for (const path of ['rust', 'proofmesh/schema', 'contracts']) {
    cpSync(join(host, path), join(temp, path), {
      recursive: true,
      filter: (src) => !['target', '.git'].includes(basename(src)) && !lstatSync(src).isSymbolicLink(),
    });
  }
  const tests = join(temp, 'rust/crates/pm-router/src/tests');
  writeFileSync(join(tests, 'web_routes.json'), JSON.stringify(routeCases));
  appendFileSync(join(tests, 'route_matrix.rs'), String.raw`
#[tokio::test]
async fn web_route_contract() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("web_routes.json")).unwrap();
    for (profile, routes) in [
        ("core-read", RouteGroup::CORE_READ.as_slice()),
        ("core", RouteGroup::STANDARD_CORE.as_slice()),
        ("full", RouteGroup::ALL.as_slice()),
    ] {
        let app = build_router(full_wired_state(routes));
        for case in cases.iter().filter(|case| case["profile"] == profile) {
            let path = case["path"].as_str().unwrap();
            let req = match case["method"].as_str().unwrap() {
                "GET" => request(path),
                "POST" => post_json(path, None, json!({})),
                _ => panic!("unsupported probe {case}"),
            };
            let (status, _, body) = call(app.clone(), req).await;
            match case["expected"].as_str().unwrap() {
                "mounted" => assert!(!matches!(status.as_u16(), 404 | 405), "{case}: {status}"),
                "method_not_allowed" => assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED, "{case}"),
                code => {
                    assert_eq!(status, StatusCode::NOT_FOUND, "{case}");
                    assert_eq!(json(&body)["error"], code, "{case}");
                }
            }
        }
    }
}
`);
  const output = execFileSync('cargo', ['test', '--locked', '-p', 'pm-router', '--lib', 'tests::route_matrix::web_route_contract', '--', '--exact'], {
    cwd: join(temp, 'rust'),
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
  });
  process.stdout.write(output);
  if (!output.includes('1 passed') || routeCases.length === 0) throw new Error('Native probe did not run');
  console.log('Native route probes:', routeCases.length);
} catch (error) {
  if (error.stdout) process.stdout.write(error.stdout);
  throw error;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
