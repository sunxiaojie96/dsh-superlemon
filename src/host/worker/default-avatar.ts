/**
 * 旧版本新建 Worker 时自动写入的默认头像。
 *
 * 现在不再生成默认 SVG；扫描头像文件时忽略内容完全相同的旧文件，
 * 让没有头像的 Worker 统一显示 Bot 图标。
 */
export const LEGACY_DEFAULT_WORKER_AVATAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
<rect width="64" height="64" rx="16" fill="#F3ECDE"/>
<path d="M20 30c0-7.2 5.4-13 12-13s12 5.8 12 13v6c0 7.2-5.4 13-12 13s-12-5.8-12-13z" fill="#3A3731"/>
<path d="M32 17v-5" stroke="#C9A24B" stroke-width="2.4" stroke-linecap="round"/>
<circle cx="32" cy="10" r="2.6" fill="#C9A24B"/>
<circle cx="27" cy="30" r="2.2" fill="#F3ECDE"/>
<circle cx="37" cy="30" r="2.2" fill="#F3ECDE"/>
<path d="M27 37c1.8 1.8 3.5 2.6 5 2.6s3.2-.8 5-2.6" stroke="#F3ECDE" stroke-width="2" stroke-linecap="round" fill="none"/>
<path d="M22 50h20" stroke="#D8CBB4" stroke-width="2" stroke-linecap="round" opacity=".7"/>
</svg>
`
