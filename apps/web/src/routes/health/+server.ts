import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = () => {
  return json(
    {
      status: 'ok',
      service: 'fin4ncy-web',
      timestamp: new Date().toISOString()
    },
    {
      status: 200,
      headers: {
        'cache-control': 'no-store'
      }
    }
  );
};
