import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { api, getDirectImageUrl } from '../utils/api';
import { Plus, Search, AlertTriangle, Image as ImageIcon, PackagePlus, Edit, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import ImagePreviewModal from '../components/ImagePreviewModal';
import { db } from '../utils/firebase';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { buildPendingMap, computeAvailableBalance } from '../utils/stockHelper';
import './Inventory.css';

export default function Inventory() {
  const [items, setItems] = useState([]);
  const [pendingMap, setPendingMap] = useState({});
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [newItem, setNewItem] = useState({ name: '', minStock: 0, category: '', imageFile: null, imageUrl: '', order: 999, baseUnit: 'ชิ้น', packUnit: '', packSize: 1 });
  const [uploading, setUploading] = useState(false);
  const [adjustModal, setAdjustModal] = useState({ show: false, item: null, qty: 1, type: 'In' });
  const [editModal, setEditModal] = useState({ show: false, item: null, name: '', minStock: 0, category: '', order: 999, baseUnit: 'ชิ้น', packUnit: '', packSize: 1 });
  const [previewImage, setPreviewImage] = useState(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const data = await api.getData(true);
      setItems(data.inventory || []);
      setPendingMap(buildPendingMap(data.requests || []));
    } catch (e) {
      console.error(e);
    }
    setLoading(false);
  };

  useEffect(() => {
    const handleSnapshotError = (err) => {
      console.error(err);
      setLoading(false);
    };

    const unsubInv = onSnapshot(collection(db, 'inventory'), (snap) => {
      setItems(snap.docs.map((d) => d.data()));
      setLoading(false);
    }, handleSnapshotError);

    const unsubReq = onSnapshot(query(collection(db, 'requests'), where('Status', '==', 'Pending')), (snap) => {
      setPendingMap(buildPendingMap(snap.docs.map((d) => d.data())));
    }, handleSnapshotError);

    return () => {
      unsubInv();
      unsubReq();
    };
  }, []);

  const handleImageChange = (e) => {
    if (e.target.files[0]) {
      setNewItem({ ...newItem, imageFile: e.target.files[0], imageUrl: URL.createObjectURL(e.target.files[0]) });
    }
  };

  const handleAddItem = async (e) => {
    e.preventDefault();
    setUploading(true);
    try {
      let uploadedUrl = newItem.imageUrl;
      if (newItem.imageFile) {
        uploadedUrl = await api.uploadImage(newItem.imageFile);
      }
      await api.addItem({
        name: newItem.name,
        minStock: parseInt(newItem.minStock),
        category: newItem.category,
        imageUrl: uploadedUrl,
        order: parseInt(newItem.order),
        baseUnit: newItem.baseUnit,
        packUnit: newItem.packUnit,
        packSize: parseInt(newItem.packSize)
      });
      setShowModal(false);
      setNewItem({ name: '', minStock: 0, category: '', imageFile: null, imageUrl: '', order: 999, baseUnit: 'ชิ้น', packUnit: '', packSize: 1 });
      toast.success('เพิ่มพัสดุใหม่สำเร็จ');
      loadData();
    } catch (e) {
      toast.error('Error: ' + e);
    }
    setUploading(false);
  };

  const submitAdjustStock = async (e) => {
    e.preventDefault();
    const targetId = adjustModal.item.ID;
    const currentBalance = parseInt(adjustModal.item.Balance || 0);
    
    let qty_diff = 0;
    if (adjustModal.type === 'In') {
       qty_diff = parseInt(adjustModal.qty);
    } else {
       qty_diff = parseInt(adjustModal.qty) - currentBalance;
    }
    
    setItems(items.map(i => i.ID === targetId ? { ...i, Balance: currentBalance + qty_diff } : i));
    setAdjustModal({ show: false, item: null, qty: 1, type: 'In' });
    
    try {
      await api.adjustStock(targetId, qty_diff, adjustModal.type);
      toast.success('อัปเดตสต๊อกสำเร็จ');
    } catch (e) {
      toast.error('Error: ' + e);
      loadData();
    }
  };

  const handleEditItem = async (e) => {
    e.preventDefault();
    setUploading(true);
    const targetId = editModal.item.ID;
    const updatedData = {
      id: targetId,
      name: editModal.name,
      minStock: parseInt(editModal.minStock),
      category: editModal.category,
      order: editModal.order,
      baseUnit: editModal.baseUnit,
      packUnit: editModal.packUnit,
      packSize: editModal.packSize
    };

    setItems(items.map(i => i.ID === targetId ? { ...i, Name: updatedData.name, MinStock: updatedData.minStock, Category: updatedData.category, Order: updatedData.order, BaseUnit: updatedData.baseUnit, PackUnit: updatedData.packUnit, PackSize: updatedData.packSize } : i));
    setEditModal({ show: false, item: null });

    try {
      await api.updateItem(updatedData);
      toast.success('แก้ไขข้อมูลสำเร็จ');
    } catch (e) {
      toast.error('Error: ' + e);
      loadData();
    }
    setUploading(false);
  };

  const handleDeleteItem = async (id) => {
    if (!window.confirm('คุณแน่ใจหรือไม่ที่จะลบพัสดุนี้? ข้อมูลจะไม่สามารถกู้คืนได้')) return;
    
    setItems(items.filter(i => i.ID !== id));
    
    try {
      await api.deleteItem(id);
      toast.success('ลบพัสดุสำเร็จ');
    } catch (e) {
      toast.error('Error: ' + e);
      loadData();
    }
  };

  const filteredItems = items
    .filter(i => i.Name?.toLowerCase().includes(search.toLowerCase()) || i.ID?.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => (a.Order || 999) - (b.Order || 999));

  return (
    <div className="inventory-page">
      <div className="page-header">
        <h1 className="page-title">ระบบจัดการพัสดุคงคลัง</h1>
        <button className="btn btn-primary" onClick={() => setShowModal(true)}>
          <Plus size={18} /> เพิ่มพัสดุใหม่
        </button>
      </div>

      <div className="search-bar">
        <Search size={20} className="text-muted" />
        <input 
          type="text" 
          placeholder="ค้นหาชื่อ หรือ รหัสพัสดุ..." 
          value={search} 
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {loading ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '1rem' }}>
          {[1,2,3,4,5,6].map(i => (
            <div key={i} className="skeleton" style={{ height: '60px', width: '100%' }}></div>
          ))}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '1.5rem', marginTop: '1.5rem' }}>
          {filteredItems.map(item => {
            const isLow = parseInt(item.Balance) <= parseInt(item.MinStock);
            const pendingQty = pendingMap[item.ID] || 0;
            const availableBalance = computeAvailableBalance(item.Balance, pendingQty);
            const unit = item.BaseUnit || 'ชิ้น';
            return (
              <div key={item.ID} className={`item-card glass-panel ${isLow ? 'low-stock-card' : ''}`} style={{ position: 'relative', overflow: 'hidden' }}>
                <div className="item-img-container" onClick={() => setPreviewImage(getDirectImageUrl(item.ImageURL))} style={{ height: '180px' }}>
                  {item.ImageURL ? (
                    <img src={getDirectImageUrl(item.ImageURL)} alt={item.Name} className="item-img" style={{ cursor: 'pointer' }} />
                  ) : (
                    <div className="no-img"><ImageIcon size={32} /></div>
                  )}
                  {isLow && (
                    <div className="low-stock-badge">
                      <AlertTriangle size={14} /> ใกล้หมด
                    </div>
                  )}
                </div>
                
                <div className="item-info">
                  <div className="item-id">{item.ID}</div>
                  <h3 className="item-name" style={{ fontSize: '1.1rem', marginBottom: '0.5rem', lineHeight: '1.4' }}>{item.Name}</h3>
                  <div className="item-category" style={{ fontSize: '0.75rem', padding: '0.2rem 0.6rem', marginBottom: '1rem', background: 'var(--primary-light)', color: 'var(--primary)', borderRadius: '4px', display: 'inline-block' }}>{item.Category}</div>
                  
                  {pendingQty > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.78rem', padding: '0.45rem 0.65rem', marginBottom: '0.75rem', borderRadius: '8px', background: 'var(--warning-light)', color: '#92400e', fontWeight: '500' }}>
                      <span>รอจัดของ: <strong>{pendingQty} {unit}</strong></span>
                      <span>พร้อมเบิก: <strong>{availableBalance} {unit}</strong></span>
                    </div>
                  )}

                  <div className="item-stats" style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px dashed var(--border-light)', paddingTop: '1rem', marginTop: 'auto' }}>
                    <div className="stat-box">
                      <div className="stat-label" style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>คงเหลือในคลัง</div>
                      <div className={`stat-val ${isLow ? 'text-danger' : 'text-main'}`} style={{ fontSize: '1.4rem', fontWeight: '700' }}>
                        {item.Balance} <span style={{ fontSize: '0.85rem', fontWeight: 'normal', color: 'var(--text-muted)' }}>{unit}</span>
                      </div>
                    </div>
                    <div className="stat-box" style={{ textAlign: 'right' }}>
                      <div className="stat-label" style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>ขั้นต่ำ</div>
                      <div className="stat-val text-muted" style={{ fontSize: '1.4rem', fontWeight: '700' }}>
                        {item.MinStock} <span style={{ fontSize: '0.85rem', fontWeight: 'normal' }}>{unit}</span>
                      </div>
                    </div>
                  </div>
                </div>

                <div style={{ position: 'absolute', top: '0.5rem', right: '0.5rem', display: 'flex', gap: '0.25rem', background: 'rgba(255,255,255,0.95)', padding: '0.25rem', borderRadius: '8px', boxShadow: '0 2px 8px rgba(0,0,0,0.1)', backdropFilter: 'blur(4px)' }}>
                  <button className="btn-ghost" style={{ padding: '0.4rem', borderRadius: '4px' }} title="ปรับยอด/รับเข้า" onClick={() => setAdjustModal({ show: true, item: item, qty: adjustModal.type === 'In' ? 1 : (item.Balance || 0), type: 'In' })}>
                    <PackagePlus size={16} className="text-primary" />
                  </button>
                  <button className="btn-ghost" style={{ padding: '0.4rem', borderRadius: '4px' }} title="แก้ไข" onClick={() => setEditModal({ show: true, item: item, name: item.Name, minStock: item.MinStock, category: item.Category, order: item.Order || 999, baseUnit: item.BaseUnit || 'ชิ้น', packUnit: item.PackUnit || '', packSize: item.PackSize || 1 })}>
                    <Edit size={16} />
                  </button>
                  <button className="btn-ghost text-danger" style={{ padding: '0.4rem', borderRadius: '4px' }} title="ลบ" onClick={() => handleDeleteItem(item.ID)}>
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showModal && createPortal(
        <div className="modal-overlay">
          <div className="modal-content glass-panel animate-fade-in">
            <h2>เพิ่มพัสดุใหม่</h2>
            <form onSubmit={handleAddItem}>
              <div className="form-group">
                <label>รูปภาพพัสดุ</label>
                <input type="file" accept="image/*" onChange={handleImageChange} />
                {newItem.imageUrl && <img src={newItem.imageUrl} className="preview-img" alt="preview" />}
              </div>
              <div className="form-group">
                <label>ชื่อพัสดุ (เช่น กระดาษ A4)</label>
                <input type="text" required value={newItem.name} onChange={e => setNewItem({...newItem, name: e.target.value})} />
              </div>
              <div className="form-group">
                <label>หมวดหมู่</label>
                <select required value={newItem.category} onChange={e => setNewItem({...newItem, category: e.target.value})} style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', border: '1px solid var(--border-light)' }}>
                  <option value="">-- เลือกหมวดหมู่ --</option>
                  <option value="หมวดเครื่องเขียนและอุปกรณ์สำนักงาน">หมวดเครื่องเขียนและอุปกรณ์สำนักงาน</option>
                  <option value="หมวดอุปกรณ์อิเล็กทรอนิกส์และไอที">หมวดอุปกรณ์อิเล็กทรอนิกส์และไอที</option>
                  <option value="หมวดผลิตภัณฑ์กระดาษและซอง">หมวดผลิตภัณฑ์กระดาษและซอง</option>
                  <option value="หมวดผลิตภัณฑ์และอุปกรณ์ทำความสะอาด">หมวดผลิตภัณฑ์และอุปกรณ์ทำความสะอาด</option>
                  <option value="อื่นๆ">อื่นๆ</option>
                </select>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                <div className="form-group">
                  <label>แจ้งเตือนเมื่อของเหลือน้อยกว่า</label>
                  <input type="number" required value={newItem.minStock} onChange={e => setNewItem({...newItem, minStock: e.target.value})} />
                </div>
                <div className="form-group">
                  <label>ลำดับแสดงผล (1 ขึ้นก่อน)</label>
                  <input type="number" required value={newItem.order} onChange={e => setNewItem({...newItem, order: e.target.value})} />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '1rem' }}>
                <div className="form-group">
                  <label>หน่วยนับ (เช่น ด้าม)</label>
                  <input type="text" required value={newItem.baseUnit} onChange={e => setNewItem({...newItem, baseUnit: e.target.value})} />
                </div>
                <div className="form-group">
                  <label>หน่วยแพ็ค (ถ้ามี)</label>
                  <input type="text" placeholder="เช่น กล่อง" value={newItem.packUnit} onChange={e => setNewItem({...newItem, packUnit: e.target.value})} />
                </div>
                <div className="form-group">
                  <label>1 แพ็คมีกี่ชิ้น?</label>
                  <input type="number" min="1" value={newItem.packSize} onChange={e => setNewItem({...newItem, packSize: parseInt(e.target.value)})} disabled={!newItem.packUnit} />
                </div>
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-ghost" onClick={() => setShowModal(false)}>ยกเลิก</button>
                <button type="submit" className="btn btn-primary" disabled={uploading}>{uploading ? 'กำลังบันทึก...' : 'บันทึกข้อมูล'}</button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {adjustModal.show && createPortal(
        <div className="modal-overlay">
          <div className="modal-content glass-panel animate-fade-in" style={{ maxWidth: '450px' }}>
            <h2>จัดการสต๊อกพัสดุ</h2>
            <p className="text-muted" style={{ marginBottom: '1rem' }}>พัสดุ: <strong>{adjustModal.item.Name}</strong> (ปัจจุบัน: {adjustModal.item.Balance} {adjustModal.item.BaseUnit || 'ชิ้น'})</p>
            <form onSubmit={submitAdjustStock}>
              
              <div className="form-group" style={{ display: 'flex', gap: '1rem', marginBottom: '1.5rem', padding: '1rem', background: 'var(--bg-base)', borderRadius: 'var(--radius-md)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', margin: 0 }}>
                  <input 
                    type="radio" 
                    name="adjustType" 
                    checked={adjustModal.type === 'In'} 
                    onChange={() => setAdjustModal({...adjustModal, type: 'In', qty: 1})}
                    style={{ width: 'auto' }}
                  /> 
                  <span style={{ fontWeight: adjustModal.type === 'In' ? 'bold' : 'normal' }}>รับของใหม่ (Restock)</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', margin: 0 }}>
                  <input 
                    type="radio" 
                    name="adjustType" 
                    checked={adjustModal.type === 'Adjust'} 
                    onChange={() => setAdjustModal({...adjustModal, type: 'Adjust', qty: adjustModal.item.Balance || 0})}
                    style={{ width: 'auto' }}
                  /> 
                  <span style={{ fontWeight: adjustModal.type === 'Adjust' ? 'bold' : 'normal' }}>เช็คยอด (Check)</span>
                </label>
              </div>

              <div className="form-group">
                <label>{adjustModal.type === 'In' ? `จำนวนที่รับเข้ามาเพิ่ม (${adjustModal.item.BaseUnit || 'ชิ้น'})` : `ยอดคงเหลือนับจริง (${adjustModal.item.BaseUnit || 'ชิ้น'})`}</label>
                <input 
                  type="number" 
                  required 
                  min={adjustModal.type === 'In' ? "1" : "0"} 
                  value={adjustModal.qty} 
                  onChange={e => setAdjustModal({...adjustModal, qty: e.target.value})} 
                  style={{ fontSize: '1.5rem', padding: '0.75rem', textAlign: 'center' }}
                />
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-ghost" onClick={() => setAdjustModal({ show: false, item: null, qty: 1, type: 'In' })}>ยกเลิก</button>
                <button type="submit" className="btn btn-primary" disabled={uploading}>
                  {uploading ? 'กำลังบันทึก...' : 'ยืนยันการทำรายการ'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {editModal.show && createPortal(
        <div className="modal-overlay">
          <div className="modal-content glass-panel animate-fade-in">
            <h2>แก้ไขข้อมูลพัสดุ</h2>
            <form onSubmit={handleEditItem}>
              <div className="form-group">
                <label>ชื่อพัสดุ (เช่น กระดาษ A4)</label>
                <input type="text" required value={editModal.name} onChange={e => setEditModal({...editModal, name: e.target.value})} />
              </div>
              <div className="form-group">
                <label>หมวดหมู่</label>
                <select required value={editModal.category} onChange={e => setEditModal({...editModal, category: e.target.value})} style={{ width: '100%', padding: '0.75rem', borderRadius: '8px', border: '1px solid var(--border-light)' }}>
                  <option value="">-- เลือกหมวดหมู่ --</option>
                  <option value="หมวดเครื่องเขียนและอุปกรณ์สำนักงาน">หมวดเครื่องเขียนและอุปกรณ์สำนักงาน</option>
                  <option value="หมวดอุปกรณ์อิเล็กทรอนิกส์และไอที">หมวดอุปกรณ์อิเล็กทรอนิกส์และไอที</option>
                  <option value="หมวดผลิตภัณฑ์กระดาษและซอง">หมวดผลิตภัณฑ์กระดาษและซอง</option>
                  <option value="หมวดผลิตภัณฑ์และอุปกรณ์ทำความสะอาด">หมวดผลิตภัณฑ์และอุปกรณ์ทำความสะอาด</option>
                  <option value="อื่นๆ">อื่นๆ</option>
                </select>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                <div className="form-group">
                  <label>แจ้งเตือนเมื่อของเหลือน้อยกว่า</label>
                  <input type="number" required min="0" value={editModal.minStock} onChange={e => setEditModal({...editModal, minStock: e.target.value})} />
                </div>
                <div className="form-group">
                  <label>ลำดับแสดงผล (1 ขึ้นก่อน)</label>
                  <input type="number" required value={editModal.order} onChange={e => setEditModal({...editModal, order: parseInt(e.target.value)})} />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '1rem' }}>
                <div className="form-group">
                  <label>หน่วยนับ (เช่น ด้าม)</label>
                  <input type="text" required value={editModal.baseUnit} onChange={e => setEditModal({...editModal, baseUnit: e.target.value})} />
                </div>
                <div className="form-group">
                  <label>หน่วยแพ็ค (ถ้ามี)</label>
                  <input type="text" placeholder="เช่น กล่อง" value={editModal.packUnit} onChange={e => setEditModal({...editModal, packUnit: e.target.value})} />
                </div>
                <div className="form-group">
                  <label>1 แพ็คมีกี่ชิ้น?</label>
                  <input type="number" min="1" value={editModal.packSize} onChange={e => setEditModal({...editModal, packSize: parseInt(e.target.value)})} disabled={!editModal.packUnit} />
                </div>
              </div>
              <div className="modal-actions">
                <button type="button" className="btn btn-ghost" onClick={() => setEditModal({ show: false, item: null })}>ยกเลิก</button>
                <button type="submit" className="btn btn-primary" disabled={uploading}>
                  {uploading ? 'กำลังบันทึก...' : 'บันทึกการแก้ไข'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}
      
      <ImagePreviewModal imageUrl={previewImage} onClose={() => setPreviewImage(null)} />
    </div>
  );
}
