import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: {
    name: 'BuyLens 买手透视镜',
    description: 'Chrome/Edge 侧边栏原地出结论：严格只读采集当前商品 SKU、报价阶段与详情图（含 AVIF 本地转码与框选洗标/尺码表截图）。',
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
