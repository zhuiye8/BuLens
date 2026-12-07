import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: {
    name: 'BuyLens 买手透视镜',
    description: '给家人挑商品。在商品页点一下，看价格、材质、尺码和退换条件。',
    version: '0.2.0',
    action: {
      default_title: '打开 BuyLens 买手侧边栏',
    },
    permissions: ['activeTab', 'scripting', 'sidePanel', 'storage', 'tabs'],
    host_permissions: [
      'http://127.0.0.1/*',
      'http://localhost/*',
      'https://*.alicdn.com/*',
      'https://*.taobaocdn.com/*',
      'https://*.360buyimg.com/*',
      'https://*.jd.com/*',
      'https://*.pddpic.com/*',
    ],
  },
});
