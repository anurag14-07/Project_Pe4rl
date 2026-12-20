import { check, sleep } from "k6";
import http from "k6/http";

/**
 * Public read-only load scenario for Part 10.
 *
 * Runs 200 concurrent visitors against cached public pages plus a small
 * uncached-path share. It never signs in, claims, submits or calls GitHub.
 *
 * Usage:
 *   k6 run -e BASE_URL=https://staging.example \
 *     -e REPO_OWNER=seed-org-1 -e REPO_NAME=seed-repo-01 \
 *     docs/ops/loadtest/k6-public.js
 */

const BASE_URL = (__ENV.BASE_URL || "http://localhost:3100").replace(/\/+$/, "");
const REPO_OWNER = __ENV.REPO_OWNER || "seed-org-1";
const REPO_NAME = __ENV.REPO_NAME || "seed-repo-01";

export const options = {
  scenarios: {
    public_browse: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { target: 200, duration: "30s" },
        { target: 200, duration: "5m" },
        { target: 0, duration: "30s" },
      ],
      gracefulRampDown: "30s",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    checks: ["rate>0.99"],
    http_req_duration: ["p(95)<800"],
    "http_req_duration{page:home}": ["p(95)<400"],
    "http_req_duration{page:repos}": ["p(95)<400"],
    "http_req_duration{page:repo}": ["p(95)<400"],
    "http_req_duration{page:leaderboard}": ["p(95)<400"],
    "http_req_duration{page:issues}": ["p(95)<400"],
    "http_req_duration{page:legal}": ["p(95)<400"],
    "http_req_duration{page:uncached}": ["p(95)<800"],
  },
};

const PATHS = [
  { page: "home", path: "/" },
  { page: "repos", path: "/repos" },
  { page: "repo", path: `/repos/${REPO_OWNER}/${REPO_NAME}` },
  { page: "leaderboard", path: "/leaderboard" },
  { page: "issues", path: "/issues" },
  { page: "legal", path: "/privacy" },
  { page: "legal", path: "/terms" },
];

export default function publicBrowse() {
  const vu = __VU;
  const iter = __ITER;
  const useUncached = (vu + iter) % 10 === 0;
  const target = useUncached
    ? { page: "uncached", path: `/repos?cursor=loadtest-${vu}-${iter}` }
    : PATHS[(vu + iter) % PATHS.length];

  const response = http.get(`${BASE_URL}${target.path}`, {
    tags: { page: target.page },
    headers: { accept: "text/html" },
    timeout: "10s",
  });

  check(response, {
    "status is 200": (r) => r.status === 200,
    "html content": (r) => (r.headers["Content-Type"] || "").includes("text/html"),
  });

  sleep(1);
}
