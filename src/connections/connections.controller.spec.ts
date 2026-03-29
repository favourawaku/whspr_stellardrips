import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import 'reflect-metadata';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ConnectionsController } from './connections.controller';
import { ConnectionsService } from './connections.service';

const mockSvc = {
  sendRequest: jest.fn(),
  acceptRequest: jest.fn(),
  declineRequest: jest.fn(),
  withdrawRequest: jest.fn(),
  removeConnection: jest.fn(),
  getConnections: jest.fn(),
  getConnectionRequests: jest.fn(),
  getMutualConnections: jest.fn(),
  getConnectionCount: jest.fn(),
};

class MockJwt {
  canActivate(ctx: any) {
    ctx.switchToHttp().getRequest().user = { id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' };
    return true;
  }
}

describe('ConnectionsController', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const m: TestingModule = await Test.createTestingModule({
      controllers: [ConnectionsController],
      providers: [{ provide: ConnectionsService, useValue: mockSvc }],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(MockJwt)
      .compile();

    app = m.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => jest.clearAllMocks());

  it('PATCH decline', async () => {
    mockSvc.declineRequest.mockResolvedValue({ id: 'r' });
    await request(app.getHttpServer())
      .patch('/api/connections/requests/c0eebc99-9c0b-4ef8-bb6d-6bb9bd380c33/decline')
      .expect(200);
  });

  it('DELETE withdraw request', async () => {
    mockSvc.withdrawRequest.mockResolvedValue({ id: 'r' });
    await request(app.getHttpServer())
      .delete('/api/connections/requests/c0eebc99-9c0b-4ef8-bb6d-6bb9bd380c33')
      .expect(200);
  });

  it('GET connections list', async () => {
    mockSvc.getConnections.mockResolvedValue([]);
    await request(app.getHttpServer())
      .get('/api/connections')
      .query({ sortBy: 'mutualCount', order: 'asc' })
      .expect(200);
  });

  it('GET mutual', async () => {
    mockSvc.getMutualConnections.mockResolvedValue(['p1']);
    const res = await request(app.getHttpServer())
      .get('/api/connections/mutual')
      .query({ otherUserId: 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380b22' })
      .expect(200);
    expect(res.body).toEqual(['p1']);
  });
});
