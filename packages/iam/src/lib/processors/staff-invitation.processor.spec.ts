import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PrismaService } from '@smartchain/db';

import { STAFF_INVITATION_JOB } from '../domain/staff-invitation.types';
import { EmailService } from '../services/email.service';
import { StaffInvitationProcessor } from './staff-invitation.processor';

const mockUser = {
  id: 'u1',
  email: 'test@example.com',
  fullName: 'Test User',
  status: 'PENDING',
  deletedAt: null,
};

const mockToken = {
  rawToken: 'tenant-id.abc123',
  expiresAt: new Date(Date.now() + 48 * 3600 * 1000),
};

function makePrisma(
  overrides: {
    user?: object | null;
    userToken?: object | null;
  } = {},
) {
  const user = overrides.user !== undefined ? overrides.user : mockUser;
  const userToken =
    overrides.userToken !== undefined ? overrides.userToken : mockToken;

  return {
    withTenant: jest
      .fn()
      .mockImplementation(
        async (_tenantId: string, fn: (_: object) => Promise<unknown>) =>
          fn({
            user: { findFirst: jest.fn().mockResolvedValue(user) },
            userToken: {
              findFirst: jest.fn().mockResolvedValue(userToken),
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
          }),
      ),
  } as unknown as jest.Mocked<PrismaService>;
}

describe('StaffInvitationProcessor', () => {
  let processor: StaffInvitationProcessor;
  let emailService: jest.Mocked<EmailService>;
  let prisma: jest.Mocked<PrismaService>;

  beforeEach(async () => {
    emailService = {
      sendInvitationEmail: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<EmailService>;

    prisma = makePrisma();

    const moduleRef = await Test.createTestingModule({
      providers: [
        StaffInvitationProcessor,
        { provide: EmailService, useValue: emailService },
        { provide: PrismaService, useValue: prisma },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue('http://app.test') },
        },
      ],
    }).compile();

    processor = moduleRef.get(StaffInvitationProcessor);
  });

  it('sends invitation email on successful processing', async () => {
    const job = {
      name: STAFF_INVITATION_JOB,
      data: { tenantId: 't1', userId: 'u1' },
    } as any;
    await processor.process(job);
    expect(emailService.sendInvitationEmail).toHaveBeenCalledWith(
      expect.objectContaining({ toEmail: mockUser.email }),
    );
  });

  it('skips unknown job names', async () => {
    const job = { name: 'other-job', data: {} } as any;
    await processor.process(job);
    expect(emailService.sendInvitationEmail).not.toHaveBeenCalled();
  });

  it('throws when user is not found', async () => {
    prisma = makePrisma({ user: null });
    const moduleRef = await Test.createTestingModule({
      providers: [
        StaffInvitationProcessor,
        { provide: EmailService, useValue: emailService },
        { provide: PrismaService, useValue: prisma },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue('http://app.test') },
        },
      ],
    }).compile();
    processor = moduleRef.get(StaffInvitationProcessor);

    const job = {
      name: STAFF_INVITATION_JOB,
      data: { tenantId: 't1', userId: 'u1' },
    } as any;
    await expect(processor.process(job)).rejects.toThrow(/not found/);
  });

  it('throws when rawToken already cleared (idempotent duplicate guard)', async () => {
    prisma = makePrisma({ userToken: { ...mockToken, rawToken: null } });
    const moduleRef = await Test.createTestingModule({
      providers: [
        StaffInvitationProcessor,
        { provide: EmailService, useValue: emailService },
        { provide: PrismaService, useValue: prisma },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue('http://app.test') },
        },
      ],
    }).compile();
    processor = moduleRef.get(StaffInvitationProcessor);

    const job = {
      name: STAFF_INVITATION_JOB,
      data: { tenantId: 't1', userId: 'u1' },
    } as any;
    await expect(processor.process(job)).rejects.toThrow(/duplicate delivery/);
  });

  it('throws when user is not PENDING', async () => {
    prisma = makePrisma({ user: { ...mockUser, status: 'ACTIVE' } });
    const moduleRef = await Test.createTestingModule({
      providers: [
        StaffInvitationProcessor,
        { provide: EmailService, useValue: emailService },
        { provide: PrismaService, useValue: prisma },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue('http://app.test') },
        },
      ],
    }).compile();
    processor = moduleRef.get(StaffInvitationProcessor);

    const job = {
      name: STAFF_INVITATION_JOB,
      data: { tenantId: 't1', userId: 'u1' },
    } as any;
    await expect(processor.process(job)).rejects.toThrow(/ACTIVE/);
  });
});
