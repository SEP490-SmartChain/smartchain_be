import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@smartchain/db';
import { StaffInvitationProcessor } from './staff-invitation.processor';
import { EmailService } from '../services/email.service';
import { STAFF_INVITATION_JOB } from '../domain/staff-invitation.types';

describe('StaffInvitationProcessor', () => {
  let processor: StaffInvitationProcessor;
  let emailService: jest.Mocked<EmailService>;
  let prisma: jest.Mocked<PrismaService>;

  beforeEach(async () => {
    emailService = {
      sendInvitationEmail: jest.fn(),
    } as any;

    prisma = {
      withTenant: jest.fn().mockImplementation(async (t, fn) =>
        fn({
          user: {
            findFirst: jest.fn().mockResolvedValue({
              email: 'test@a.com',
              fullName: 'Test',
              status: 'PENDING',
            }),
          },
          userToken: {
            findFirst: jest.fn().mockResolvedValue({ expiresAt: new Date() }),
          },
        }),
      ),
    } as any;

    const moduleRef = await Test.createTestingModule({
      providers: [
        StaffInvitationProcessor,
        { provide: EmailService, useValue: emailService },
        { provide: PrismaService, useValue: prisma },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue('http://localhost') },
        },
      ],
    }).compile();

    processor = moduleRef.get(StaffInvitationProcessor);
  });

  it('processes success', async () => {
    const job = {
      name: STAFF_INVITATION_JOB,
      data: { tenantId: 't1', userId: 'u1', rawToken: 't.t' },
    } as any;
    await processor.process(job);
    expect(emailService.sendInvitationEmail).toHaveBeenCalled();
  });

  it('throws error for invalid user', async () => {
    prisma.withTenant = jest.fn().mockImplementation(async (t, fn) =>
      fn({
        user: { findFirst: jest.fn().mockResolvedValue(null) },
      }),
    );
    const job = {
      name: STAFF_INVITATION_JOB,
      data: { tenantId: 't1', userId: 'u1', rawToken: 't.t' },
    } as any;
    await expect(processor.process(job)).rejects.toThrow(/not found/);
  });
});
