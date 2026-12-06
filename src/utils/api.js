import { db } from './firebase';
import { collection, getDocs, doc, setDoc, updateDoc, deleteDoc, getDoc, query, where, writeBatch } from 'firebase/firestore';
import { buildPendingMap, computeAvailableBalance } from './stockHelper.js';

export const GAS_URL = 'https://script.google.com/macros/s/AKfycbzXM2X88G_b6PGlcB9fjJ9frOhcUkA-WYvbmmKH1sWs9eqGb1eIKGZmy11ChbbpNy0/exec';

let cacheData = null;
let lastFetchTime = 0;
const CACHE_TTL = 30000;

export const getDirectImageUrl = (url) => {
  if (!url) return '';
  
  // รองรับลิงก์ Google Drive หลายรูปแบบ
  let fileId = null;
  
  // รูปแบบ 1: /file/d/ID/view
  const matchD = url.match(/\/d\/([a-zA-Z0-9-_]+)/);
  if (matchD && matchD[1]) fileId = matchD[1];
  
  // รูปแบบ 2: ?id=ID (เช่น open?id= หรือ uc?id= หรือ thumbnail?id=)
  if (!fileId) {
    const matchId = url.match(/[?&]id=([a-zA-Z0-9-_]+)/);
    if (matchId && matchId[1]) fileId = matchId[1];
  }

  if (fileId) {
    // ใช้ endpoint thumbnail ของ Google Drive (ดึงภาพความละเอียดสูง w1000)
    return `https://drive.google.com/thumbnail?id=${fileId}&sz=w1000`;
  }
  
  return url;
};

// Helper: Backup to GAS silently
const backupToGAS = (payload) => {
  fetch(GAS_URL, {
    method: 'POST',
    body: JSON.stringify(payload)
  }).catch(e => console.error("GAS Backup failed:", e));
};

export const api = {
  clearCache: () => {
    cacheData = null;
    lastFetchTime = 0;
  },

  async getData(forceRefetch = false) {
    try {
      const now = Date.now();
      if (!forceRefetch && cacheData && (now - lastFetchTime < CACHE_TTL)) {
        return cacheData;
      }

      // 1. เร็วดั่งสายฟ้า: ดึงข้อมูลจาก Firebase ก่อนเลย
      const invSnap = await getDocs(collection(db, 'inventory'));
      let inventory = [];
      invSnap.forEach(d => inventory.push(d.data()));

      // ถ้า Firebase ว่างเปล่า (ใช้งานครั้งแรก) ให้ไปดูดข้อมูลจาก Google Sheets มาใส่ Firebase
      if (inventory.length === 0) {
        console.log("Firebase is empty. Syncing from Google Sheets...");
        const res = await fetch(`${GAS_URL}?action=getData`);
        const gasData = await res.json();
        
        // Save to Firebase
        const batch = writeBatch(db);
        for(let item of gasData.inventory || []) batch.set(doc(db, 'inventory', item.ID), item);
        for(let req of gasData.requests || []) {
          req.docId = req.RequestID + '_' + req.ItemID;
          batch.set(doc(db, 'requests', req.docId), req);
        }
        for(let dep of gasData.departments || []) batch.set(doc(db, 'departments', dep.ID), dep);
        for(let tx of gasData.transactions || []) batch.set(doc(db, 'transactions', tx.TxID), tx);
        await batch.commit();
        
        cacheData = gasData;
        lastFetchTime = Date.now();
        return gasData;
      }

      // ถ้ามีข้อมูลแล้ว ดึงส่วนที่เหลือพร้อมกันทั้งหมดเพื่อความเร็ว (Promise.all)
      const [reqSnap, depSnap, txSnap] = await Promise.all([
        getDocs(collection(db, 'requests')),
        getDocs(collection(db, 'departments')),
        getDocs(collection(db, 'transactions'))
      ]);
      
      let requests = []; reqSnap.forEach(d => requests.push({ ...d.data(), docId: d.id }));
      let departments = []; depSnap.forEach(d => departments.push(d.data()));
      let transactions = []; txSnap.forEach(d => transactions.push(d.data()));

      const result = { inventory, requests, departments, transactions };
      cacheData = result;
      lastFetchTime = Date.now();

      return result;
    } catch (e) {
      console.error("Firebase Error, falling back to GAS:", e);
      const res = await fetch(`${GAS_URL}?action=getData`);
      return await res.json();
    }
  },

  async uploadImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = async () => {
        const res = await fetch(GAS_URL, {
          method: 'POST',
          body: JSON.stringify({
            action: 'uploadImage',
            filename: file.name,
            mimeType: file.type,
            base64: reader.result
          })
        });
        const data = await res.json();
        if (data.status === 'success') resolve(data.url);
        else reject(data.message);
      };
      reader.readAsDataURL(file);
    });
  },

  async addItem(item) {
    // 1. ส่งไปขอ ID จากหน้า Google Sheets ก่อน เพื่อให้รหัสตรงกัน (เช่น ITM-005)
    const res = await fetch(GAS_URL, { method: 'POST', body: JSON.stringify({ action: 'addItem', ...item }) });
    const data = await res.json();
    
    if (data.status === 'success' && data.id) {
      // 2. ได้ ID มาแล้ว ค่อยเซฟลง Firebase
      const itemData = { 
        ID: data.id, 
        Balance: 0, 
        Name: item.name || '', 
        ImageURL: item.imageUrl || '', 
        MinStock: item.minStock || 0, 
        Category: item.category || '',
        Order: item.order || 999,
        BaseUnit: item.baseUnit || 'ชิ้น',
        PackUnit: item.packUnit || '',
        PackSize: item.packSize || 1
      };
      await setDoc(doc(db, 'inventory', data.id), itemData);
    }
    api.clearCache();
    return data;
  },

  async updateItem(item) {
    // 1. เซฟลง Firebase (เร็ว)
    const updateData = {
      Name: item.name || '', 
      MinStock: item.minStock || 0, 
      Category: item.category || '',
      Order: item.order || 999,
      BaseUnit: item.baseUnit || 'ชิ้น',
      PackUnit: item.packUnit || '',
      PackSize: item.packSize || 1
    };
    if (item.imageUrl !== undefined) {
      updateData.ImageURL = item.imageUrl;
    }
    await updateDoc(doc(db, 'inventory', item.id), updateData);
    
    // 2. ยิงแบ็กอัปไป GAS (เงียบๆ)
    backupToGAS({ action: 'updateItem', ...item });
    api.clearCache();
    return { status: 'success' };
  },

  async deleteItem(id) {
    await deleteDoc(doc(db, 'inventory', id));
    backupToGAS({ action: 'deleteItem', id });
    api.clearCache();
    return { status: 'success' };
  },

  async createRequest(requester, department, items) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error('กรุณาเลือกพัสดุอย่างน้อย 1 รายการ');
    }

    // Fetch live inventory & pending reservations directly from Firestore before committing
    const [pendingSnap, invSnaps] = await Promise.all([
      getDocs(query(collection(db, 'requests'), where('Status', '==', 'Pending'))),
      Promise.all(items.map(item => getDoc(doc(db, 'inventory', item.id))))
    ]);

    const pendingMap = buildPendingMap(pendingSnap.docs.map(d => d.data()));

    items.forEach((item, index) => {
      const requestedQty = parseInt(item.quantity, 10) || 0;
      if (requestedQty <= 0) {
        throw new Error(`จำนวนของ ${item.name || item.id} ไม่ถูกต้อง`);
      }

      const invSnap = invSnaps[index];
      const invBalance = invSnap.exists() ? (parseInt(invSnap.data().Balance, 10) || 0) : 0;
      const available = computeAvailableBalance(invBalance, pendingMap[item.id] || 0);

      if (requestedQty > available) {
        throw new Error(`สต๊อก ${item.name || item.id} ไม่เพียงพอ (เหลือให้เบิกได้จริง ${available} ${item.baseUnit || 'ชิ้น'})`);
      }

      // Guard against duplicate item rows in the same request
      pendingMap[item.id] = (pendingMap[item.id] || 0) + requestedQty;
    });

    const reqId = 'REQ-' + Date.now();
    const dateStr = new Date().toISOString();
    
    // Save to Firebase immediately for real-time UI updates
    const batch = writeBatch(db);
    for (const item of items) {
      const docId = reqId + '_' + item.id;
      batch.set(doc(db, 'requests', docId), {
        RequestID: reqId,
        Date: dateStr,
        Requester: requester,
        ItemID: item.id,
        Quantity: parseInt(item.quantity, 10),
        Status: 'Pending',
        Department: department || '',
        FulfillerName: ''
      });
    }
    await batch.commit();
    api.clearCache();
    
    // Background sync to GAS
    backupToGAS({ action: 'createRequest', requester, department, items, reqId, dateStr });
    
    return { status: 'success', requestId: reqId };
  },

  async fulfillRequest(requestId, fulfillerName) {
    // 1. อัปเดตฝั่ง Firebase ทันที (เพื่อให้ UI เร็ว)
    const q = query(collection(db, 'requests'), where('RequestID', '==', requestId));
    const reqSnap = await getDocs(q);
    
    let txCount = 0;
    for (const docSnap of reqSnap.docs) {
       const reqData = docSnap.data();
       await updateDoc(docSnap.ref, { Status: 'Fulfilled' });
       
       const invRef = doc(db, 'inventory', reqData.ItemID);
       const invSnap = await getDoc(invRef);
       if (invSnap.exists()) {
          const currentBalance = parseInt(invSnap.data().Balance) || 0;
          await updateDoc(invRef, { Balance: currentBalance - parseInt(reqData.Quantity) });
       }
       
       const txData = { 
         TxID: 'TX-' + Date.now() + '-' + txCount, 
         Date: new Date().toISOString(), 
         Type: 'Out', 
         ItemID: reqData.ItemID, 
         Quantity: reqData.Quantity, 
         RefReqID: requestId,
         FulfillerName: fulfillerName || 'Admin',
         RequesterName: reqData.Requester || ''
       };
       await setDoc(doc(db, 'transactions', txData.TxID), txData);
       txCount++;
    }
    // 2. แบ็กอัปไป GAS
    backupToGAS({ action: 'fulfillRequest', requestId, fulfillerName });
    api.clearCache();
    return { status: 'success' };
  },

  async fulfillItem(docId, fulfillerName, fulfillQty = null) {
    const reqRef = doc(db, 'requests', docId);
    const reqSnap = await getDoc(reqRef);
    if (!reqSnap.exists()) throw new Error('Item not found');
    
    const reqData = reqSnap.data();
    if (reqData.Status !== 'Pending') return { status: 'already_fulfilled' };
    
    const qty = parseInt(reqData.Quantity, 10) || 1;
    const qtyToFulfill = fulfillQty ? parseInt(fulfillQty, 10) : qty;
    
    if (qtyToFulfill <= 0) return { status: 'success' };

    const invRef = doc(db, 'inventory', reqData.ItemID);
    const invSnap = await getDoc(invRef);
    let currentBalance = 0;
    if (invSnap.exists()) {
      currentBalance = parseInt(invSnap.data().Balance, 10) || 0;
      if (currentBalance < qtyToFulfill) throw new Error('สต๊อกคงเหลือไม่เพียงพอสำหรับการจ่าย');
    }

    const requestId = reqData.RequestID;

    // Close the item at the fulfilled quantity so any unfulfilled remainder immediately returns to AvailableBalance
    if (qtyToFulfill < qty) {
      await updateDoc(reqRef, {
        Quantity: qtyToFulfill,
        RequestedQuantity: reqData.RequestedQuantity || qty,
        Status: 'Fulfilled',
        FulfillerName: fulfillerName || 'Admin'
      });
    } else {
      await updateDoc(reqRef, {
        Status: 'Fulfilled',
        FulfillerName: fulfillerName || 'Admin'
      });
    }

    if (invSnap.exists()) {
      await updateDoc(invRef, { Balance: currentBalance - qtyToFulfill });
    }
    
    const txData = { 
      TxID: 'TX-' + Date.now() + '-' + Math.floor(Math.random()*1000), 
      Date: new Date().toISOString(), 
      Type: 'Out', 
      ItemID: reqData.ItemID, 
      Quantity: qtyToFulfill, 
      RefReqID: requestId,
      FulfillerName: fulfillerName || 'Admin',
      RequesterName: reqData.Requester || ''
    };
    await setDoc(doc(db, 'transactions', txData.TxID), txData);
    
    const q = query(collection(db, 'requests'), where('RequestID', '==', requestId));
    const allReqs = await getDocs(q);
    const allDone = allReqs.docs.every(d => d.data().Status !== 'Pending');
    if (allDone) {
      backupToGAS({ action: 'fulfillRequest', requestId, fulfillerName });
    }
    
    api.clearCache();
    return { status: 'success' };
  },

  async undoFulfillItem(docId) {
    const reqRef = doc(db, 'requests', docId);
    const reqSnap = await getDoc(reqRef);
    if (!reqSnap.exists()) throw new Error('Item not found');
    
    const reqData = reqSnap.data();
    if (reqData.Status !== 'Fulfilled') throw new Error('Can only undo Fulfilled items');
    
    await updateDoc(reqRef, { Status: 'Pending' });
    
    const qty = parseInt(reqData.Quantity) || 1;
    
    const invRef = doc(db, 'inventory', reqData.ItemID);
    const invSnap = await getDoc(invRef);
    if (invSnap.exists()) {
       const currentBalance = parseInt(invSnap.data().Balance) || 0;
       await updateDoc(invRef, { Balance: currentBalance + qty });
    }
    
    const q = query(collection(db, 'transactions'), 
      where('RefReqID', '==', reqData.RequestID), 
      where('ItemID', '==', reqData.ItemID), 
      where('Type', '==', 'Out'),
      where('Quantity', '==', qty)
    );
    const txSnap = await getDocs(q);
    if (txSnap.docs.length > 0) {
      await deleteDoc(txSnap.docs[0].ref);
    }
    
    api.clearCache();
    return { status: 'success' };
  },

  async confirmReceipt(requestId) {
    const q = query(collection(db, 'requests'), where('RequestID', '==', requestId));
    const reqSnap = await getDocs(q);
    for (const docSnap of reqSnap.docs) {
       if (docSnap.data().Status === 'Fulfilled') {
         await updateDoc(docSnap.ref, { Status: 'Completed' });
       }
    }
    api.clearCache();
    return { status: 'success' };
  },

  async deleteRequest(requestId) {
    const q = query(collection(db, 'requests'), where('RequestID', '==', requestId));
    const reqSnap = await getDocs(q);
    for (const docSnap of reqSnap.docs) {
      await deleteDoc(docSnap.ref);
    }
    backupToGAS({ action: 'deleteRequest', requestId });
    api.clearCache();
    return { status: 'success' };
  },

  async adjustStock(itemId, quantity, type = 'Adjust') {
    const invRef = doc(db, 'inventory', itemId);
    const invSnap = await getDoc(invRef);
    if (invSnap.exists()) {
       const currentBalance = parseInt(invSnap.data().Balance) || 0;
       const diff = parseInt(quantity);
       await updateDoc(invRef, { Balance: currentBalance + diff });
       
       let finalType = type;
       if (type === 'Adjust') {
           finalType = diff > 0 ? 'AdjustIn' : 'AdjustOut';
       }
       
       const txData = { TxID: 'TX-' + Date.now(), Date: new Date().toISOString(), Type: finalType, ItemID: itemId, Quantity: Math.abs(diff) };
       await setDoc(doc(db, 'transactions', txData.TxID), txData);
       backupToGAS({ action: 'adjustStock', itemId, quantity: Math.abs(diff), type: finalType });
    }
    api.clearCache();
    return { status: 'success' };
  },

  async deleteTransaction(txId) {
    await deleteDoc(doc(db, 'transactions', txId));
    backupToGAS({ action: 'deleteTransaction', txId });
    api.clearCache();
    return { status: 'success' };
  },

  async toggleSystemStatus(isOpen) {
    const sysRef = doc(db, 'settings', 'system');
    await setDoc(sysRef, { isRequisitionOpen: isOpen }, { merge: true });
    return { status: 'success' };
  },

  async batchRestock(items, restockerName, receiptUrl) {
    const txIdBase = 'TX-IN-' + Date.now();
    for(let i = 0; i < items.length; i++) {
      const item = items[i];
      const invRef = doc(db, 'inventory', item.id);
      const invSnap = await getDoc(invRef);
      if(invSnap.exists()) {
        const currentBalance = parseInt(invSnap.data().Balance) || 0;
        await updateDoc(invRef, { Balance: currentBalance + parseInt(item.quantity) });
        
        const txData = {
          TxID: `${txIdBase}-${i}`,
          Date: new Date().toISOString(),
          Type: 'In',
          ItemID: item.id,
          Quantity: item.quantity,
          RestockerName: restockerName,
          ReceiptURL: receiptUrl || ''
        };
        await setDoc(doc(db, 'transactions', txData.TxID), txData);
      }
    }
    backupToGAS({ action: 'batchRestock', items, restockerName, receiptUrl });
    api.clearCache();
    return { status: 'success' };
  },

  async addDepartment(name, order) {
    const res = await fetch(GAS_URL, { method: 'POST', body: JSON.stringify({ action: 'addDepartment', name, order }) });
    const data = await res.json();
    if (data.status === 'success' && data.id) {
      await setDoc(doc(db, 'departments', data.id), { ID: data.id, Name: name, Order: order || 999 });
    }
    api.clearCache();
    return data;
  },

  async updateDepartment(id, name, order) {
    await updateDoc(doc(db, 'departments', id), { Name: name, Order: order || 999 });
    backupToGAS({ action: 'updateDepartment', id, name, order });
    api.clearCache();
    return { status: 'success' };
  },

  async deleteDepartment(id) {
    await deleteDoc(doc(db, 'departments', id));
    backupToGAS({ action: 'deleteDepartment', id });
    api.clearCache();
    return { status: 'success' };
  },

  // --- Staff Management ---
  async getStaff() {
    const snap = await getDocs(collection(db, 'staff'));
    let staffList = [];
    snap.forEach(d => staffList.push(d.data()));
    return staffList.sort((a, b) => (a.Name || '').localeCompare(b.Name || ''));
  },
  
  async addStaff(staffData) {
    const newId = 'STF-' + Date.now();
    const data = { ID: newId, ...staffData };
    await setDoc(doc(db, 'staff', newId), data);
    return data;
  },
  
  async updateStaff(id, data) {
    await updateDoc(doc(db, 'staff', id), data);
    return { status: 'success' };
  },
  
  async deleteStaff(id) {
    await deleteDoc(doc(db, 'staff', id));
    return { status: 'success' };
  },

  // --- System Settings ---
  async getSystemSettings() {
    try {
      const snap = await getDoc(doc(db, 'settings', 'system'));
      if (snap.exists()) return snap.data();
      return { fiscalYear: '', semesterStart: '', semesterEnd: '' };
    } catch(e) {
      console.error(e);
      return { fiscalYear: '', semesterStart: '', semesterEnd: '' };
    }
  },
  
  async saveSystemSettings(data) {
    await setDoc(doc(db, 'settings', 'system'), data, { merge: true });
    return { status: 'success' };
  }
};
