import { Request, Response } from 'express';
import { RequestIdMiddleware } from './request-id.middleware';

describe('RequestIdMiddleware', () => {
  const middleware = new RequestIdMiddleware();

  const makeReq = (headerValue?: string): Partial<Request> => ({
    header: jest.fn().mockReturnValue(headerValue) as unknown as Request['header'],
  });
  const makeRes = (): Partial<Response> => ({
    setHeader: jest.fn(),
  });

  it('generates a request id when none is provided', () => {
    const req = makeReq(undefined) as Request;
    const res = makeRes() as Response;
    const next = jest.fn();

    middleware.use(req, res, next);

    expect(req.requestId).toEqual(expect.any(String));
    expect(req.requestId!.length).toBeGreaterThan(0);
    expect(res.setHeader).toHaveBeenCalledWith('X-Request-ID', req.requestId);
    expect(next).toHaveBeenCalled();
  });

  it('reuses an inbound X-Request-ID header', () => {
    const req = makeReq('inbound-id-123') as Request;
    const res = makeRes() as Response;
    const next = jest.fn();

    middleware.use(req, res, next);

    expect(req.requestId).toBe('inbound-id-123');
    expect(res.setHeader).toHaveBeenCalledWith('X-Request-ID', 'inbound-id-123');
  });

  it('generates a new id when the inbound header is blank', () => {
    const req = makeReq('   ') as Request;
    const res = makeRes() as Response;
    const next = jest.fn();

    middleware.use(req, res, next);

    expect(req.requestId).not.toBe('   ');
    expect(req.requestId!.length).toBeGreaterThan(0);
  });
});
