import axios from 'axios';

interface HealthEnvelope {
  success: true;
  data: {
    status: 'ok' | 'degraded' | 'down';
    timestamp: string;
    uptime: number;
  };
  meta: {
    timestamp: string;
    path: string;
    requestId: string;
  };
}

describe('GET /api/health', () => {
  it('should report the service as healthy', async () => {
    const res = await axios.get<HealthEnvelope>(`/api/health`);

    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({
      success: true,
      data: { status: 'ok' },
      meta: { path: '/api/health' },
    });
    expect(res.data.meta.requestId).toBeTruthy();
  });
});
