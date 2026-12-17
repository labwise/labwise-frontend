'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter, useParams } from 'next/navigation';
import adminApi from '@/lib/admin-api';
import { Trash2, Upload, Loader2 } from 'lucide-react';
import dynamic from 'next/dynamic';

const RichTextEditor = dynamic(() => import('@/components/ui/RichTextEditor'), { ssr: false });
import DetailHtmlInput from '@/components/ui/DetailHtmlInput';
import { isDesignedDetailHtml } from '@/lib/detail-html';

interface Group { id: string; name: string; pointRate: number; }

interface Category {
  id: string;
  name: string;
  parentId: string | null;
  children?: Category[];
}
interface ProductImage {
  id: string;
  url: string;
  isPrimary: boolean;
}

export default function EditProductPage() {
  const router = useRouter();
  const { id } = useParams<{ id: string }>();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [images, setImages] = useState<ProductImage[]>([]);
  const [uploading, setUploading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [error, setError] = useState('');

  const [selectedMainId, setSelectedMainId] = useState('');
  const [selectedSubId, setSelectedSubId] = useState('');
  const [pointPolicy, setPointPolicy] = useState<'DEFAULT' | 'CUSTOM'>('DEFAULT');
  const [customPointRates, setCustomPointRates] = useState<Record<string, string>>({});

  const [form, setForm] = useState({
    name: '', slug: '', categoryId: '', sku: '', manufacturer: '',
    casNumber: '', unit: '', specifications: '', price: '', costPrice: '',
    stockQuantity: '0', minOrderQty: '1', maxOrderQty: '',
    description: '', sdsFileUrl: '', countryOfOrigin: '',
    taxType: 'TAXABLE', isActive: true, isDisplayed: true, isOnSale: true,
  });

  // 상세 설명 입력 방식(LW-20261217-016). 디자인 상세페이지(lw-detail)는 편집기에 넣으면 스타일이 지워지므로 HTML 입력으로 다룬다.
  const [descMode, setDescMode] = useState<'editor' | 'html'>('editor');
  const switchDescMode = (mode: 'editor' | 'html') => {
    if (mode === descMode) return;
    if (mode === 'editor' && isDesignedDetailHtml(form.description)
      && !window.confirm('편집기로 바꾸면 디자인 상세페이지의 스타일과 배치가 지워질 수 있습니다. 바꿀까요?')) return;
    setDescMode(mode);
  };


  const price = Number(form.price) || 0;
  const costPrice = Number(form.costPrice) || 0;
  const margin = price > 0 && costPrice > 0 ? ((price - costPrice) / price * 100).toFixed(1) : null;
  const profit = price > 0 && costPrice > 0 ? price - costPrice : null;

  useEffect(() => {
    setLoading(true);
    Promise.all([
      adminApi.get('/admin/categories'),
      adminApi.get(`/admin/products/${id}`),
      adminApi.get('/admin/groups'),
    ]).then(([catRes, prodRes, grpRes]) => {
      const cats: Category[] = catRes.data;
      setCategories(cats);
      setGroups(grpRes.data);
      const p = prodRes.data;
      setImages(p.images ?? []);
      setPointPolicy(p.pointPolicy === 'CUSTOM' ? 'CUSTOM' : 'DEFAULT');
      if (p.pointPolicy === 'CUSTOM' && p.customPointRates) {
        const strRates: Record<string, string> = {};
        for (const [k, v] of Object.entries(p.customPointRates)) strRates[k] = String(v);
        setCustomPointRates(strRates);
      }

      // Determine main/sub from categoryId
      const catId = p.categoryId ?? '';
      let mainId = catId;
      let subId = '';
      const isSubCat = cats.some((c) => c.children?.some((ch) => ch.id === catId));
      if (isSubCat) {
        const parent = cats.find((c) => c.children?.some((ch) => ch.id === catId));
        mainId = parent?.id ?? '';
        subId = catId;
      }
      setSelectedMainId(mainId);
      setSelectedSubId(subId);

      setForm({
        name: p.name ?? '', slug: p.slug ?? '', categoryId: p.categoryId ?? '',
        sku: p.sku ?? '', manufacturer: p.manufacturer ?? '', casNumber: p.casNumber ?? '',
        unit: p.unit ?? '', specifications: p.specifications ?? '', price: String(p.price ?? ''),
        costPrice: p.costPrice ? String(p.costPrice) : '',
        stockQuantity: String(p.stockQuantity ?? 0), minOrderQty: String(p.minOrderQty ?? 1),
        maxOrderQty: p.maxOrderQty ? String(p.maxOrderQty) : '',
        description: p.description ?? '', sdsFileUrl: p.sdsFileUrl ?? '',
        countryOfOrigin: p.countryOfOrigin ?? '', taxType: p.taxType ?? 'TAXABLE',
        isActive: p.isActive ?? true, isDisplayed: p.isDisplayed ?? true, isOnSale: p.isOnSale ?? true,
      });
      setDescMode(isDesignedDetailHtml(p.description) ? 'html' : 'editor');
    }).finally(() => setLoading(false));
  }, [id]);

  const mainCategories = categories;
  const subCategories = categories.find((c) => c.id === selectedMainId)?.children ?? [];

  function handleMainCategoryChange(mainId: string) {
    setSelectedMainId(mainId);
    setSelectedSubId('');
    set('categoryId', mainId);
  }

  function handleSubCategoryChange(subId: string) {
    setSelectedSubId(subId);
    set('categoryId', subId || selectedMainId);
  }

  function set(field: string, value: string | boolean) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    if (!files.length) return;
    setUploading(true);
    for (const file of files) {
      try {
        const fd = new FormData();
        fd.append('file', file);
        const { data } = await adminApi.post('/admin/uploads/image', fd);
        const { data: imgData } = await adminApi.post(`/admin/products/${id}/images`, {
          url: data.url,
          isPrimary: images.length === 0,
        });
        setImages((prev) => [...prev, imgData]);
      } catch {
        setError('이미지 업로드에 실패했습니다.');
      }
    }
    setUploading(false);
    e.target.value = '';
  }

  async function deleteImage(imageId: string) {
    await adminApi.delete(`/admin/products/images/${imageId}`);
    setImages((prev) => prev.filter((img) => img.id !== imageId));
  }

  async function generateDescription() {
    if (!form.name.trim()) return alert('상품명을 먼저 입력해주세요.');
    setAiLoading(true);
    try {
      const mainCat = categories.find((c) => c.id === selectedMainId);
      const subCat = mainCat?.children?.find((c) => c.id === selectedSubId);
      const categoryLabel = subCat?.name ?? mainCat?.name;
      const { data } = await adminApi.post('/admin/products/generate-description', {
        name: form.name,
        manufacturer: form.manufacturer,
        specifications: form.specifications,
        casNumber: form.casNumber,
        unit: form.unit,
        category: categoryLabel,
      });
      set('description', data.description);
    } catch {
      setError('AI 설명 생성에 실패했습니다. ANTHROPIC_API_KEY 설정을 확인해주세요.');
    } finally {
      setAiLoading(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      await adminApi.put(`/admin/products/${id}`, {
        ...form,
        price: Number(form.price),
        costPrice: form.costPrice ? Number(form.costPrice) : undefined,
        stockQuantity: Number(form.stockQuantity),
        minOrderQty: Number(form.minOrderQty),
        maxOrderQty: form.maxOrderQty ? Number(form.maxOrderQty) : null,
        pointPolicy,
        customPointRates:
          pointPolicy === 'CUSTOM'
            ? Object.fromEntries(
                Object.entries(customPointRates)
                  .filter(([, v]) => v !== '')
                  .map(([k, v]) => [k, Number(v)])
              )
            : undefined,
      });
      router.push('/admin/products');
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string | string[] } } })?.response?.data?.message;
      setError(Array.isArray(msg) ? msg.join(', ') : msg || '저장에 실패했습니다.');
    } finally {
      setSaving(false);
    }
  }

  const field = (label: string, key: keyof typeof form, type = 'text') => (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-1">{label}</label>
      <input
        type={type}
        value={form[key] as string}
        onChange={(e) => set(key, e.target.value)}
        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
      />
    </div>
  );

  if (loading) {
    return <div className="py-16 text-center text-sm text-gray-400">불러오는 중...</div>;
  }

  return (
    <div>
      <div className="flex items-center gap-3 mb-6">
        <button onClick={() => router.back()} className="text-gray-400 hover:text-gray-600 text-sm">← 뒤로</button>
        <h1 className="text-xl font-bold text-gray-900">상품 수정</h1>
      </div>

      {error && <div className="bg-red-50 text-red-700 text-sm rounded-lg px-4 py-3 mb-4">{error}</div>}

      <form onSubmit={handleSave} className="space-y-6">
        {/* 기본 정보 */}
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-6">
          <h2 className="font-semibold text-gray-800 mb-4">기본 정보</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {field('상품명', 'name')}
            {field('슬러그', 'slug')}

            {/* 메인 카테고리 */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">메인 카테고리</label>
              <select
                value={selectedMainId}
                onChange={(e) => handleMainCategoryChange(e.target.value)}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">메인 카테고리 선택</option>
                {mainCategories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>

            {/* 서브 카테고리 */}
            {subCategories.length > 0 && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">서브 카테고리</label>
                <select
                  value={selectedSubId}
                  onChange={(e) => handleSubCategoryChange(e.target.value)}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="">서브 카테고리 선택 (선택 안 하면 메인으로 등록)</option>
                  {subCategories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
            )}

            {field('SKU', 'sku')}
            {field('제조사', 'manufacturer')}
            {field('CAS 번호', 'casNumber')}
            {field('단위', 'unit')}
            {field('사양', 'specifications')}
          </div>
        </div>

        {/* 가격/재고 */}
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-6">
          <h2 className="font-semibold text-gray-800 mb-4">가격 / 재고</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {field('판매가 (원)', 'price', 'number')}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">공급가 (원)</label>
              <input
                type="number"
                value={form.costPrice}
                onChange={(e) => set('costPrice', e.target.value)}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="선택 입력"
              />
              {margin !== null && (
                <p className="mt-1 text-xs text-emerald-600">
                  마진 {margin}% · 이익 {profit?.toLocaleString()}원
                </p>
              )}
            </div>
            {field('재고 수량', 'stockQuantity', 'number')}
            {field('최소 주문 수량', 'minOrderQty', 'number')}
            {field('최대 주문 수량 (미입력 시 무제한)', 'maxOrderQty', 'number')}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">과세구분</label>
              <select
                value={form.taxType}
                onChange={(e) => set('taxType', e.target.value)}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="TAXABLE">과세 (VAT 10%)</option>
                <option value="ZERO_RATE">영세율 (0%)</option>
                <option value="TAX_EXEMPT">면세</option>
              </select>
            </div>
            {field('원산지 (예: 미국, 독일)', 'countryOfOrigin')}
          </div>
        </div>

        {/* 이미지 관리 */}
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-6">
          <h2 className="font-semibold text-gray-800 mb-4">상품 이미지</h2>
          <input ref={fileInputRef} type="file" accept="image/*" multiple className="hidden" onChange={handleFileChange} />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="flex items-center gap-2 rounded-lg border-2 border-dashed border-gray-300 px-6 py-4 text-sm text-gray-500 hover:border-blue-400 hover:text-blue-600 transition-colors mb-4 disabled:opacity-50"
          >
            {uploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Upload className="h-5 w-5" />}
            {uploading ? '업로드 중...' : '이미지 파일 선택 (여러 장 가능)'}
          </button>
          {images.length > 0 && (
            <div className="flex flex-wrap gap-3">
              {images.map((img) => (
                <div key={img.id} className="relative group">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={img.url} alt="" className={`w-28 h-28 object-cover rounded-xl border-2 ${img.isPrimary ? 'border-blue-500' : 'border-gray-200'}`} />
                  {img.isPrimary && (
                    <span className="absolute top-1 left-1 rounded bg-blue-600 px-1.5 py-0.5 text-xs text-white">대표</span>
                  )}
                  <button
                    type="button"
                    onClick={() => deleteImage(img.id)}
                    className="absolute top-1 right-1 rounded bg-red-500 p-0.5 text-white opacity-0 group-hover:opacity-100 transition-opacity"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 상세 정보 */}
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-6">
          <h2 className="font-semibold text-gray-800 mb-4">상세 정보</h2>
          <div className="space-y-4">
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-sm font-medium text-gray-700">상품 상세 설명</label>
                <button
                  type="button"
                  onClick={generateDescription}
                  disabled={aiLoading}
                  className="flex items-center gap-1.5 rounded-lg bg-purple-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-purple-700 disabled:opacity-50"
                >
                  {aiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '✦'}
                  {aiLoading ? 'AI 생성 중...' : 'AI로 설명 생성'}
                </button>
              </div>
              <div className="mb-2 flex gap-1 text-xs" role="group" aria-label="상세 설명 입력 방식">
                {(['editor', 'html'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={descMode === mode}
                    onClick={() => switchDescMode(mode)}
                    className={`rounded-md px-2.5 py-1 font-medium ${descMode === mode ? 'bg-gray-900 text-white' : 'border border-gray-300 text-gray-600 hover:bg-gray-50'}`}
                  >
                    {mode === 'editor' ? '편집기' : 'HTML 직접 입력'}
                  </button>
                ))}
              </div>
              {descMode === 'html' ? (
                <DetailHtmlInput
                  value={form.description}
                  onChange={(html) => set('description', html)}
                  onImageUpload={async (file) => {
                  const fd = new FormData();
                  fd.append('file', file);
                  const { data } = await adminApi.post('/admin/uploads/image', fd);
                  return data.url;
                }}
                />
              ) : (
              <RichTextEditor
                value={form.description}
                onChange={(html) => set('description', html)}
                onImageUpload={async (file) => {
                  const fd = new FormData();
                  fd.append('file', file);
                  const { data } = await adminApi.post('/admin/uploads/image', fd);
                  return data.url;
                }}
                placeholder="상품 상세 설명을 입력하세요. 이미지, 표, 링크 등을 삽입할 수 있습니다."
              />
              )}
            </div>
            {field('SDS 파일 URL', 'sdsFileUrl')}
            {form.casNumber.trim() && !form.sdsFileUrl.trim() && form.isActive && form.isDisplayed && (
              <p className="text-xs text-amber-600">
                ⚠ CAS번호가 입력된 상품은 SDS 파일을 첨부해야 판매 노출(활성화+진열) 상태로 저장할 수 있습니다.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-6 pt-1">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={form.isActive} onChange={(e) => set('isActive', e.target.checked)} className="rounded" />
                <span className="text-sm text-gray-700">활성화 (전체)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={form.isDisplayed} onChange={(e) => set('isDisplayed', e.target.checked)} className="rounded" />
                <span className="text-sm text-gray-700">목록에 진열</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={form.isOnSale} onChange={(e) => set('isOnSale', e.target.checked)} className="rounded" />
                <span className="text-sm text-gray-700">판매 가능</span>
              </label>
            </div>
          </div>
        </div>

        {/* 적립금 정책 */}
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-6">
          <h2 className="font-semibold text-gray-800 mb-4">적립금 정책</h2>
          <div className="flex gap-6 mb-4">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="radio" checked={pointPolicy === 'DEFAULT'} onChange={() => setPointPolicy('DEFAULT')} />
              <span className="text-sm text-gray-700">기본 설정 (그룹별 기본 적립율 적용)</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="radio" checked={pointPolicy === 'CUSTOM'} onChange={() => setPointPolicy('CUSTOM')} />
              <span className="text-sm text-gray-700">개별 설정</span>
            </label>
          </div>
          {pointPolicy === 'CUSTOM' && groups.length > 0 && (
            <div className="border border-gray-200 rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-2 text-left text-gray-600 font-medium">회원 그룹</th>
                    <th className="px-4 py-2 text-left text-gray-600 font-medium">기본 적립율</th>
                    <th className="px-4 py-2 text-left text-gray-600 font-medium">개별 적립율 (%)</th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => (
                    <tr key={g.id} className="border-t border-gray-100">
                      <td className="px-4 py-2 text-gray-700">{g.name}</td>
                      <td className="px-4 py-2 text-gray-500">{g.pointRate}%</td>
                      <td className="px-4 py-2">
                        <input
                          type="number"
                          min="0"
                          step="0.1"
                          value={customPointRates[g.id] ?? ''}
                          onChange={(e) => setCustomPointRates((prev) => ({ ...prev, [g.id]: e.target.value }))}
                          placeholder={String(g.pointRate)}
                          className="w-24 border border-gray-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-3">
          <button type="button" onClick={() => router.back()} className="px-5 py-2 border border-gray-300 rounded-lg text-sm text-gray-600 hover:bg-gray-50">취소</button>
          <button type="submit" disabled={saving} className="px-5 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
            {saving ? '저장 중...' : '저장'}
          </button>
        </div>
      </form>
    </div>
  );
}
