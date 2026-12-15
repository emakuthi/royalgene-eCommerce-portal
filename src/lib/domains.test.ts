import { describe, it, expect } from 'vitest';
import { dnsRecordName, wwwRecordName } from './domains';

describe('dnsRecordName', () => {
  it('is "@" for a domain itself', () => {
    expect(dnsRecordName('myshop.co.ke')).toBe('@');
    expect(dnsRecordName('myshop.com')).toBe('@');
    expect(dnsRecordName('myshop.co.uk')).toBe('@');
  });

  it('is the part in front for a sub-address', () => {
    expect(dnsRecordName('shop.myshop.co.ke')).toBe('shop');
    expect(dnsRecordName('shop.myshop.com')).toBe('shop');
    expect(dnsRecordName('online.shop.myshop.co.ke')).toBe('online.shop');
  });

  it('ignores case and a trailing dot', () => {
    expect(dnsRecordName('Shop.MyShop.CO.KE.')).toBe('shop');
  });
});

describe('wwwRecordName', () => {
  it('puts www in front of the record name', () => {
    expect(wwwRecordName('myshop.co.ke')).toBe('www');
    expect(wwwRecordName('shop.myshop.co.ke')).toBe('www.shop');
  });
});
