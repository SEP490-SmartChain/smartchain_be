import nx from '@nx/eslint-plugin';

export default [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],

  {
    ignores: ['**/dist', '**/node_modules', '**/generated'],
  },

  // ---------------------------------------------------------------------------
  // Ranh giới module — thứ biến "Modular Monolith" thành ràng buộc máy kiểm tra
  //
  // Đồ thị phụ thuộc phải là DAG. Mỗi module chỉ được với tới đúng những gì
  // liệt kê bên dưới; import ngoài danh sách là ESLint fail, CI đỏ.
  //
  // KHÔNG có luật catch-all { sourceTag: '*', onlyDependOnLibsWithTags: ['*'] }.
  // Chính việc bỏ nó đi mới làm các ràng buộc phía trên có hiệu lực.
  // Hệ quả: mọi project BẮT BUỘC phải có tag, nếu không sẽ bị từ chối.
  // ---------------------------------------------------------------------------
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: ['^.*/eslint(\\.base)?\\.config\\.[cm]?[jt]s$'],
          depConstraints: [
            // SS-990 commercial contracts and onboarding finance.
            {
              sourceTag: 'scope:billing',
              onlyDependOnLibsWithTags: [
                'scope:shared',
                'scope:db',
                'scope:iam',
                'scope:uploads',
              ],
            },
            // --- Tầng ứng dụng: được ghép mọi lib, nhưng app không import app ---
            {
              sourceTag: 'type:app',
              onlyDependOnLibsWithTags: ['type:feature', 'type:infra'],
            },

            // --- Tầng hạ tầng: đáy của DAG ---
            {
              sourceTag: 'scope:shared',
              onlyDependOnLibsWithTags: ['scope:shared'],
            },
            {
              sourceTag: 'scope:db',
              onlyDependOnLibsWithTags: ['scope:shared', 'scope:db'],
            },

            // --- Tầng domain: mỗi module khai báo chính xác tầm với của mình ---
            {
              sourceTag: 'scope:iam',
              onlyDependOnLibsWithTags: ['scope:shared', 'scope:db'],
            },
            {
              sourceTag: 'scope:catalog',
              onlyDependOnLibsWithTags: [
                'scope:shared',
                'scope:db',
                'scope:iam',
              ],
            },
            {
              sourceTag: 'scope:inventory',
              onlyDependOnLibsWithTags: [
                'scope:shared',
                'scope:db',
                'scope:catalog',
              ],
            },
            {
              sourceTag: 'scope:rules',
              onlyDependOnLibsWithTags: [
                'scope:shared',
                'scope:db',
                'scope:iam',
              ],
            },
            {
              sourceTag: 'scope:rating',
              onlyDependOnLibsWithTags: [
                'scope:shared',
                'scope:db',
                'scope:catalog',
              ],
            },
            {
              sourceTag: 'scope:orders',
              onlyDependOnLibsWithTags: [
                'scope:shared',
                'scope:db',
                'scope:catalog',
              ],
            },
            {
              sourceTag: 'scope:allocation',
              onlyDependOnLibsWithTags: [
                'scope:shared',
                'scope:db',
                'scope:catalog',
                'scope:inventory',
              ],
            },
            {
              sourceTag: 'scope:dispatch',
              onlyDependOnLibsWithTags: [
                'scope:shared',
                'scope:db',
                'scope:catalog',
                'scope:orders',
                'scope:rules',
                'scope:rating',
                'scope:inventory',
              ],
            },
            {
              sourceTag: 'scope:tracking',
              onlyDependOnLibsWithTags: [
                'scope:shared',
                'scope:db',
                'scope:orders',
                'scope:dispatch',
              ],
            },
            // fanout cố tình KHÔNG phụ thuộc tracking/dispatch: nó nhận domain
            // event qua EventEmitter và chỉ biết về hợp đồng sự kiện trong shared.
            // Nhờ vậy fanout có thể phát bất kỳ loại sự kiện nào mà không cần sửa.
            {
              sourceTag: 'scope:fanout',
              onlyDependOnLibsWithTags: [
                'scope:shared',
                'scope:db',
                'scope:iam',
              ],
            },
            {
              sourceTag: 'scope:reconciliation',
              onlyDependOnLibsWithTags: [
                'scope:shared',
                'scope:db',
                'scope:catalog',
                'scope:dispatch',
              ],
            },
            {
              sourceTag: 'scope:uploads',
              onlyDependOnLibsWithTags: ['scope:shared'],
            },
            // platform (dashboard, audit log) đọc dữ liệu tổng hợp THẲNG qua
            // Prisma, không gọi service của module domain. Giữ DAG sạch và
            // tránh biến platform thành nút phụ thuộc vào tất cả.
            {
              sourceTag: 'scope:platform',
              onlyDependOnLibsWithTags: ['scope:shared', 'scope:db'],
            },
          ],
        },
      ],
    },
  },

  {
    files: ['apps/**/src/**/*.ts', 'packages/**/src/**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },

  // Test được phép lỏng hơn
  {
    files: ['**/*.spec.ts', '**/*.test.ts', '**/*-e2e/**'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
];
