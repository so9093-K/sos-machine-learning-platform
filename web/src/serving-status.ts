/** 서빙 Runtime(Ray Serve)이 보고하는 애플리케이션 상태의 해석. */
const FAILED = new Set(["DEPLOY_FAILED", "UNHEALTHY"]);

export function deploymentFailed(status: string | null | undefined): boolean {
  return FAILED.has(status ?? "");
}
