import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/login', '/signup', '/terms', '/privacy', '/refund-policy', '/contact'],
        disallow: ['/dashboard'],
      },
    ],
    sitemap: 'https://ledgermatch.app/sitemap.xml',
  };
}
