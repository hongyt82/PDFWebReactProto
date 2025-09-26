// CalendarPanel.tsx
import { useMemo, useState } from 'react';

export interface CalendarPanelProps {
  value?: string | null;          // 'YYYY-MM-DD'
  onChange?: (isoDate: string) => void;
  title?: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
const toISO = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseISO = (iso?: string | null) =>
  iso ? new Date(`${iso}T00:00:00`) : new Date();

export default function CalendarPanel({
                                        value,
                                        onChange,
                                        title = '캘린더',
                                      }: CalendarPanelProps) {
  const init = parseISO(value);
  const [viewY, setViewY] = useState(init.getFullYear());
  const [viewM, setViewM] = useState(init.getMonth()); // 0-11

  const todayISO = useMemo(() => toISO(new Date()), []);
  const selectedISO = value ?? null;

  const first = new Date(viewY, viewM, 1);
  const startDay = first.getDay(); // 0=Sun
  const daysInMonth = new Date(viewY, viewM + 1, 0).getDate();

  const cells: Array<{ key: string; date: Date | null }> = [];
  for (let i = 0; i < startDay; i++) cells.push({ key: `p-${i}`, date: null });
  for (let d = 1; d <= daysInMonth; d++)
    cells.push({ key: `d-${d}`, date: new Date(viewY, viewM, d) });
  while (cells.length % 7 !== 0)
    cells.push({ key: `n-${cells.length}`, date: null });

  const goPrev = () => {
    const m = viewM - 1;
    if (m < 0) {
      setViewY(viewY - 1);
      setViewM(11);
    } else setViewM(m);
  };
  const goNext = () => {
    const m = viewM + 1;
    if (m > 11) {
      setViewY(viewY + 1);
      setViewM(0);
    } else setViewM(m);
  };

  return (
    <div className="w-72 rounded-2xl shadow p-3 bg-white border border-gray-200">
      <div className="flex items-center justify-between mb-2">
        <div className="font-semibold">{title}</div>
        <div className="flex items-center gap-2">
          <button className="px-2 py-1 rounded hover:bg-gray-100" onClick={goPrev}>
            ◀
          </button>
          <div className="text-sm text-gray-600 w-28 text-center">
            {viewY}-{pad(viewM + 1)}
          </div>
          <button className="px-2 py-1 rounded hover:bg-gray-100" onClick={goNext}>
            ▶
          </button>
        </div>
      </div>

      <div className="grid grid-cols-7 text-xs text-gray-500 mb-1">
        {['일', '월', '화', '수', '목', '금', '토'].map((w) => (
          <div key={w} className="text-center py-1">
            {w}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1">
        {cells.map(({ key, date }) => {
          if (!date) return <div key={key} className="h-9" />;
          const iso = toISO(date);
          const isToday = iso === todayISO;
          const isSelected = iso === selectedISO;

          return (
            <button
              key={key}
              onClick={() => onChange?.(iso)}
              className={[
                'h-9 rounded-md text-sm',
                'hover:bg-gray-100',
                isSelected ? 'bg-blue-600 text-white hover:bg-blue-600' : '',
                isToday && !isSelected ? 'ring-1 ring-blue-400' : '',
              ].join(' ')}
              aria-pressed={isSelected}
              aria-label={`Select ${iso}`}
            >
              {date.getDate()}
            </button>
          );
        })}
      </div>

      {selectedISO && (
        <div className="text-xs text-gray-600 mt-2">
          선택 날짜: <span className="font-medium">{selectedISO}</span>
        </div>
      )}
    </div>
  );
}
