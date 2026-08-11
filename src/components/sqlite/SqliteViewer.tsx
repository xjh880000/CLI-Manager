import { useState, useMemo } from "react";
import { Database, Table2, Loader2, AlertCircle, ChevronDown, ChevronRight, Search } from "lucide-react";
import type { SqliteTableInfo } from "../../lib/types";

interface SqliteViewerProps {
  tables: SqliteTableInfo[];
  loading: boolean;
  error: string | null;
  fileName: string;
}

export function SqliteViewer({ tables, loading, error, fileName }: SqliteViewerProps) {
  const [expandedTables, setExpandedTables] = useState<Set<string>>(new Set(tables.map(t => t.name)));
  const [searchQuery, setSearchQuery] = useState("");

  const filteredTables = useMemo(() => {
    if (!searchQuery.trim()) return tables;
    const q = searchQuery.toLowerCase();
    return tables.filter(t => {
      // 搜索表名
      if (t.name.toLowerCase().includes(q)) return true;
      // 搜索列名
      if (t.columns.some(c => c.name.toLowerCase().includes(q))) return true;
      // 搜索行数据
      if (t.rows.some(row => row.some(cell => String(cell).toLowerCase().includes(q)))) return true;
      return false;
    });
  }, [tables, searchQuery]);

  const toggleTable = (name: string) => {
    setExpandedTables(prev => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-8 text-text-tertiary">
        <Loader2 size={20} className="animate-spin mb-2" />
        <span className="text-[12px]">读取数据库...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center py-8 px-4 text-center">
        <AlertCircle size={24} className="text-danger mb-2 opacity-60" />
        <span className="text-[12px] text-danger">{error}</span>
      </div>
    );
  }

  if (tables.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-8 text-text-tertiary px-4 text-center">
        <Database size={24} className="mb-2 opacity-40" />
        <span className="text-[12px]">数据库为空</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Header */}
      <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-border shrink-0">
        <Database size={12} className="text-text-secondary shrink-0" />
        <span className="text-[12px] font-medium text-text-primary truncate flex-1">{fileName}</span>
        <span className="text-[10px] text-text-tertiary shrink-0">
          {tables.length} 个表
        </span>
      </div>

      {/* Search */}
      <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-border shrink-0">
        <Search size={11} className="text-text-tertiary shrink-0" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="搜索表名、列名或数据..."
          className="flex-1 bg-transparent text-[11px] text-text-primary placeholder:text-text-tertiary outline-none"
        />
      </div>

      {/* Tables */}
      <div className="flex-1 overflow-y-auto">
        {filteredTables.length === 0 ? (
          <div className="flex items-center justify-center py-6 text-text-tertiary text-[12px]">
            无匹配结果
          </div>
        ) : (
          filteredTables.map((table) => (
            <div key={table.name} className="border-b border-border/50 last:border-b-0">
              {/* Table header */}
              <button
                onClick={() => toggleTable(table.name)}
                className="flex items-center gap-1.5 w-full px-2 py-1.5 hover:bg-bg-tertiary/30 transition-colors text-left"
              >
                {expandedTables.has(table.name) ? (
                  <ChevronDown size={11} className="text-text-tertiary shrink-0" />
                ) : (
                  <ChevronRight size={11} className="text-text-tertiary shrink-0" />
                )}
                <Table2 size={11} className="text-accent shrink-0" />
                <span className="text-[12px] font-medium text-text-primary truncate">{table.name}</span>
                <span className="text-[10px] text-text-tertiary ml-auto shrink-0">
                  {table.columns.length} 列 · {table.row_count} 行
                  {table.rows.length < table.row_count && table.rows.length > 0 &&
                    <span className="ml-1">(显示前 {table.rows.length})</span>
                  }
                </span>
              </button>

              {/* Table content */}
              {expandedTables.has(table.name) && (
                <div className="overflow-x-auto">
                  <table className="w-full text-[11px] border-collapse">
                    <thead>
                      <tr className="bg-bg-tertiary/30">
                        <th className="text-left px-2 py-1 text-text-tertiary font-medium border-r border-border/30 w-8">#</th>
                        {table.columns.map((col) => (
                          <th
                            key={col.name}
                            className="text-left px-2 py-1 text-text-primary font-medium border-r border-border/30 whitespace-nowrap"
                            title={`${col.name} (${col.col_type || 'unknown'})`}
                          >
                            <div className="flex items-center gap-1">
                              <span>{col.name}</span>
                              {col.col_type && (
                                <span className="text-[9px] text-text-tertiary font-normal">({col.col_type})</span>
                              )}
                            </div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {table.rows.length === 0 ? (
                        <tr>
                          <td colSpan={table.columns.length + 1} className="text-center py-4 text-text-tertiary text-[12px]">
                            暂无数据
                          </td>
                        </tr>
                      ) : (
                        table.rows.map((row, rowIdx) => (
                          <tr
                            key={rowIdx}
                            className="hover:bg-bg-tertiary/20 transition-colors border-t border-border/20"
                          >
                            <td className="px-2 py-0.5 text-text-tertiary text-[10px] border-r border-border/30">
                              {rowIdx + 1}
                            </td>
                            {row.map((cell, colIdx) => (
                              <td
                                key={colIdx}
                                className="px-2 py-0.5 border-r border-border/30 max-w-[200px] truncate"
                                title={cell === null ? "NULL" : String(cell)}
                              >
                                <CellValue value={cell} />
                              </td>
                            ))}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function CellValue({ value }: { value: unknown }) {
  if (value === null || value === undefined) {
    return <span className="text-text-tertiary italic">NULL</span>;
  }

  const str = String(value);

  if (typeof value === "string" && str.startsWith("[BLOB]")) {
    return <span className="text-warning/70 italic">{str}</span>;
  }

  return <span>{str}</span>;
}
