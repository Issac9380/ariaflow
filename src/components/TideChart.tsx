import { useState, type KeyboardEvent, type MouseEvent } from 'react';
import { useI18n } from '../i18n';
import { formatSpeed } from '../lib/format';

export interface SpeedSample {
  down: number;
  up: number;
}

const WIDTH = 176;
const HEIGHT = 64;
const WINDOW = 60;

function fixed(value: number): string {
  return value.toFixed(1);
}

/** “12.4 MB/s” → ["12.4", "MB/s"] */
function splitSpeed(speed: number): [string, string] {
  const [value = '0', unit = 'B/s'] = formatSpeed(speed).split(' ');
  return [value, unit];
}

/**
 * 潮汐图：最近 60 秒的下载（面积）和上传（折线）速度，共用一个纵轴和一条基线。
 * 悬停或键盘聚焦时显示十字线和数值；读屏软件读 aria-label 摘要和下面的表格。
 */
export default function TideChart({ data }: { data: SpeedSample[] }) {
  const { t } = useI18n();
  const [hover, setHover] = useState<number | null>(null);

  const samples = data.slice(-WINDOW);
  const count = samples.length;
  const current = samples[count - 1] ?? { down: 0, up: 0 };
  const peak = samples.reduce((max, sample) => Math.max(max, sample.down, sample.up), 0);
  const averageDown =
    count > 0 ? samples.reduce((sum, sample) => sum + sample.down, 0) / count : 0;
  const averageUp =
    count > 0 ? samples.reduce((sum, sample) => sum + sample.up, 0) / count : 0;
  const scale = Math.max(peak, 1);
  const step = WIDTH / (WINDOW - 1);

  // 最新采样在右边缘，图表从右向左长出来
  const x = (index: number): number => WIDTH - (count - 1 - index) * step;
  const y = (value: number): number => HEIGHT - (value / scale) * (HEIGHT - 2);

  const downPoints = samples.map((sample, index) => `${fixed(x(index))},${fixed(y(sample.down))}`);
  const upPoints = samples.map((sample, index) => `${fixed(x(index))},${fixed(y(sample.up))}`);
  const downLine = count > 1 ? `M${downPoints.join(' L')}` : '';
  const upLine = count > 1 ? `M${upPoints.join(' L')}` : '';
  const downArea =
    count > 1
      ? `M${fixed(x(0))},${HEIGHT} L${downPoints.join(' L')} L${fixed(x(count - 1))},${HEIGHT} Z`
      : '';

  const index = hover !== null && hover < count ? hover : null;
  const hovered = index !== null ? samples[index] : null;
  const last = count - 1;

  const agoLabel = (ago: number): string => (ago === 0 ? t('chart.now') : t('chart.ago', { count: ago }));

  const onMouseMove = (event: MouseEvent<HTMLDivElement>): void => {
    if (count === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const position = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const nearest = Math.round(last - (WIDTH - position) / step);
    setHover(Math.min(last, Math.max(0, nearest)));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (count === 0) return;
    const from = index ?? last;
    switch (event.key) {
      case 'ArrowLeft':
        setHover(Math.max(0, from - 1));
        break;
      case 'ArrowRight':
        setHover(Math.min(last, from + 1));
        break;
      case 'Home':
        setHover(0);
        break;
      case 'End':
        setHover(last);
        break;
      case 'Escape':
        setHover(null);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const summary = t('chart.summary', {
    down: formatSpeed(current.down),
    up: formatSpeed(current.up),
    peak: formatSpeed(peak),
    avgDown: formatSpeed(averageDown),
    avgUp: formatSpeed(averageUp),
  });

  const legend: { key: string; speed: number; swatch: string }[] = [
    { key: 'chart.download', speed: current.down, swatch: 'bg-stream' },
    { key: 'chart.upload', speed: current.up, swatch: 'bg-upload' },
  ];

  return (
    <div className="relative">
      <div
        role="img"
        aria-label={summary}
        tabIndex={0}
        onMouseMove={onMouseMove}
        onMouseLeave={() => setHover(null)}
        onFocus={() => setHover(count > 0 ? last : null)}
        onBlur={() => setHover(null)}
        onKeyDown={onKeyDown}
        className="w-fit rounded-xs outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          width={WIDTH}
          height={HEIGHT}
          className="block overflow-visible"
          aria-hidden="true"
        >
          <line x1={0} y1={HEIGHT} x2={WIDTH} y2={HEIGHT} className="stroke-line" strokeWidth={1} />
          {downArea && <path d={downArea} className="fill-stream/20" />}
          {downLine && (
            <path
              d={downLine}
              fill="none"
              className="stroke-stream"
              strokeWidth={1.5}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}
          {upLine && (
            <path
              d={upLine}
              fill="none"
              className="stroke-upload"
              strokeWidth={1.5}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}
          {count > 0 && <circle cx={x(last)} cy={y(current.down)} r={2} className="fill-stream" />}
          {count > 0 && <circle cx={x(last)} cy={y(current.up)} r={2} className="fill-upload" />}
          {index !== null && hovered && (
            <g>
              <line
                x1={x(index)}
                x2={x(index)}
                y1={0}
                y2={HEIGHT}
                className="stroke-text-3"
                strokeWidth={1}
              />
              <circle
                cx={x(index)}
                cy={y(hovered.down)}
                r={2.5}
                className="fill-stream stroke-surface"
                strokeWidth={1}
              />
              <circle
                cx={x(index)}
                cy={y(hovered.up)}
                r={2.5}
                className="fill-upload stroke-surface"
                strokeWidth={1}
              />
            </g>
          )}
        </svg>
      </div>

      {index !== null && hovered && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-full z-20 ml-2 w-max rounded-md border border-line bg-surface-2 px-2.5 py-1.5 text-[12px] text-text-2"
        >
          <p className="font-medium text-text">{agoLabel(last - index)}</p>
          <p className="flex items-center gap-1.5 tabular-nums">
            <span className="h-2 w-2 rounded-xs bg-stream" />
            {t('chart.download')}
            <span className="ml-auto pl-3 text-text">{formatSpeed(hovered.down)}</span>
          </p>
          <p className="flex items-center gap-1.5 tabular-nums">
            <span className="h-2 w-2 rounded-xs bg-upload" />
            {t('chart.upload')}
            <span className="ml-auto pl-3 text-text">{formatSpeed(hovered.up)}</span>
          </p>
        </div>
      )}

      <div className="sr-only">
        <table>
          <caption>{t('chart.tableCaption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('chart.time')}</th>
              <th scope="col">{t('chart.download')}</th>
              <th scope="col">{t('chart.upload')}</th>
            </tr>
          </thead>
          <tbody>
            {samples.map((sample, position) => (
              <tr key={position}>
                <td>{agoLabel(last - position)}</td>
                <td>{formatSpeed(sample.down)}</td>
                <td>{formatSpeed(sample.up)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <dl className="mt-3 space-y-1">
        {legend.map(({ key, speed, swatch }) => {
          const [value, unit] = splitSpeed(speed);
          return (
            <div key={key} className="flex items-baseline gap-2">
              <dt className="flex shrink-0 items-center gap-2 text-[12px] text-text-2">
                <span className={`h-2 w-2 rounded-xs ${swatch}`} aria-hidden="true" />
                {t(key)}
              </dt>
              <dd
                className="ml-auto min-w-0 truncate text-right tabular-nums"
                title={formatSpeed(speed)}
              >
                <span className="text-[28px] leading-none font-semibold text-text">{value}</span>
                <span className="ml-1 text-[12px] text-text-2">{unit}</span>
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}
