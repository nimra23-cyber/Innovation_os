import { apiBaseUrl } from './config';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly fields?: Record<string, string>
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${apiBaseUrl()}/api${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...options?.headers },
    });
  } catch {
    throw new ApiError('Cannot reach the server. Check your connection and try again.', 0);
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new ApiError(`The server returned an unreadable response (HTTP ${res.status}).`, res.status);
  }

  const body = json as { data?: T; error?: { message?: string; fields?: Record<string, string> } };

  if (!res.ok) {
    throw new ApiError(body.error?.message || 'Request failed', res.status, body.error?.fields);
  }

  // A "data" key is authoritative even when null (e.g. 202 "report not ready yet").
  if (body && typeof body === 'object' && 'data' in body) {
    return body.data as T;
  }
  return json as T;
}

export interface ProjectSummary {
  id: string;
  title: string;
  industry: string;
  createdAt: string;
  agentStatuses: Record<string, string>;
}

export interface ProjectDetail {
  id: string;
  title: string;
  industry: string;
  description: string;
  problemStatement: string;
  targetAudience: string;
  goals: string;
  createdAt: string;
  agentStatuses: Record<string, string>;
}

export interface AgentOutput {
  id: string;
  projectId: string;
  agentType: string;
  status: string;
  output: Record<string, unknown> | null;
}

export interface ReportData {
  id: string;
  projectId: string;
  executiveSummary: string;
  keyRecommendations: string[];
  generatedAt: string;
  updatedAt: string;
  validation?: Record<string, unknown> | null;
  competitor?: Record<string, unknown> | null;
  roadmap?: Record<string, unknown> | null;
  feasibility?: Record<string, unknown> | null;
}

export const api = {
  createProject: (body: Record<string, string>) =>
    request<ProjectSummary>('/projects', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listProjects: () => request<ProjectSummary[]>('/projects'),

  getProject: (id: string) => request<ProjectDetail>(`/projects/${id}`),

  getAgentOutput: (projectId: string, agentType: string) =>
    request<AgentOutput>(`/projects/${projectId}/agents/${agentType}`),

  retryAgent: (projectId: string, agentType: string) =>
    request<{ accepted: boolean }>(`/projects/${projectId}/agents/${agentType}/retry`, {
      method: 'POST',
    }),

  getReport: (projectId: string) =>
    request<ReportData | null>(`/reports/${projectId}`),

  regenerateReport: (projectId: string) =>
    request<{ accepted: boolean }>(`/reports/${projectId}/regenerate`, { method: 'POST' }),
};
