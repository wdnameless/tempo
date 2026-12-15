import { definePlugin } from '../../tempo-sdk.mjs';

definePlugin({
  id: 'hello_js',
  tools: {
    summarize_numbers: ({ values = [] }) => {
      const nums = Array.isArray(values) ? values.map(Number).filter(Number.isFinite) : [];
      const sum = nums.reduce((acc, n) => acc + n, 0);
      return {
        count: nums.length,
        sum,
        average: nums.length ? sum / nums.length : 0,
      };
    },
  },
}).run();
