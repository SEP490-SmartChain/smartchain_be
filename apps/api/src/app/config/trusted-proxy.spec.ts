import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { Test } from '@nestjs/testing';
import { Controller, Get, Req, type INestApplication } from '@nestjs/common';
import type { Request } from 'express';

import { configureTrustedProxy } from './trusted-proxy';

@Controller()
class TestController {
  @Get('test-ip')
  getIp(@Req() req: Request) {
    return { ip: req.ip };
  }
}

describe('configureTrustedProxy', () => {
  describe('with Express instance', () => {
    it('sets trust proxy to false when TRUST_PROXY_HOPS is 0 (default)', async () => {
      const app = express();
      configureTrustedProxy(app, {
        get: () => 0,
      });

      let resolvedIp = '';
      app.get('/ip', (req, res) => {
        resolvedIp = req.ip || '';
        res.send({ ip: req.ip });
      });

      const server = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const port = (server.address() as AddressInfo).port;

      try {
        const res = await fetch(`http://127.0.0.1:${port}/ip`, {
          headers: {
            'x-forwarded-for': '203.0.113.195, 198.51.100.10',
          },
        });
        const data = (await res.json()) as { ip: string };
        // With trust proxy false, X-Forwarded-For is ignored, ip is the socket remoteAddress
        expect(data.ip).toBe('127.0.0.1');
        expect(resolvedIp).toBe('127.0.0.1');
      } finally {
        server.close();
      }
    });

    it('sets trust proxy to 1 when TRUST_PROXY_HOPS is 1, resolving client near proxy and ignoring leftmost spoofed IP', async () => {
      const app = express();
      configureTrustedProxy(app, {
        get: () => 1,
      });

      let resolvedIp = '';
      app.get('/ip', (req, res) => {
        resolvedIp = req.ip || '';
        res.send({ ip: req.ip });
      });

      const server = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const port = (server.address() as AddressInfo).port;

      try {
        // Attacker injects '1.1.1.1', but proxy appends real client IP '203.0.113.195'
        const res = await fetch(`http://127.0.0.1:${port}/ip`, {
          headers: {
            'x-forwarded-for': '1.1.1.1, 203.0.113.195',
          },
        });
        const data = (await res.json()) as { ip: string };
        // With trust proxy 1, rightmost IP before the proxy is taken (203.0.113.195), NOT spoofed leftmost (1.1.1.1)
        expect(data.ip).toBe('203.0.113.195');
        expect(resolvedIp).toBe('203.0.113.195');
      } finally {
        server.close();
      }
    });

    it('distinguishes two different client IPs through proxy into distinct buckets', async () => {
      const app = express();
      configureTrustedProxy(app, {
        get: () => 1,
      });

      app.get('/ip', (req, res) => {
        res.send({ ip: req.ip });
      });

      const server = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const port = (server.address() as AddressInfo).port;

      try {
        const resA = await fetch(`http://127.0.0.1:${port}/ip`, {
          headers: { 'x-forwarded-for': '203.0.113.1' },
        });
        const dataA = (await resA.json()) as { ip: string };

        const resB = await fetch(`http://127.0.0.1:${port}/ip`, {
          headers: { 'x-forwarded-for': '203.0.113.2' },
        });
        const dataB = (await resB.json()) as { ip: string };

        expect(dataA.ip).toBe('203.0.113.1');
        expect(dataB.ip).toBe('203.0.113.2');
        expect(dataA.ip).not.toBe(dataB.ip);
      } finally {
        server.close();
      }
    });

    it('throws when TRUST_PROXY_HOPS is invalid (e.g. 2 or negative)', () => {
      const app = express();
      expect(() =>
        configureTrustedProxy(app, {
          get: () => 2,
        }),
      ).toThrow('Invalid TRUST_PROXY_HOPS: 2. Only 0 or 1 is supported.');
    });
  });

  describe('with Nest application', () => {
    let nestApp: INestApplication;
    let baseUrl: string;

    afterEach(async () => {
      if (nestApp) {
        await nestApp.close();
      }
    });

    it('configures trust proxy on Nest application adapter', async () => {
      const module = await Test.createTestingModule({
        controllers: [TestController],
      }).compile();

      nestApp = module.createNestApplication();
      configureTrustedProxy(nestApp, {
        get: () => 1,
      });

      await nestApp.listen(0, '127.0.0.1');
      const port = (nestApp.getHttpServer().address() as AddressInfo).port;
      baseUrl = `http://127.0.0.1:${port}`;

      const res = await fetch(`${baseUrl}/test-ip`, {
        headers: {
          'x-forwarded-for': 'attacker.spoofed.ip, 198.51.100.42',
        },
      });
      const data = (await res.json()) as { ip: string };
      expect(data.ip).toBe('198.51.100.42');
    }, 15000);
  });
});
