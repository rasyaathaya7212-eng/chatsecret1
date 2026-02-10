import { db, auth } from './firebase-config.js';
import { 
    collection, 
    addDoc, 
    query, 
    orderBy, 
    onSnapshot, 
    serverTimestamp,
    doc,
    setDoc,
    getDoc,
    updateDoc,
    arrayUnion,
    arrayRemove,
    increment
} from "https://www.gstatic.com/firebasejs/9.23.0/firebase-firestore.js";
import { UI } from './ui.js';
import { Call } from './call.js';

export const Chat = {
    currentRoomId: null,
    unsubscribe: null,
    roomUnsubscribe: null, // Listener for room metadata
    mediaRecorder: null,
    audioChunks: [],
    isAdmin: false,

    init() {
        // Room Controls
        const createBtn = document.getElementById('create-room-btn');
        const joinBtn = document.getElementById('join-room-btn');
        const leaveBtn = document.getElementById('leave-room-btn');

        if (createBtn) createBtn.addEventListener('click', () => this.createRoom());
        if (joinBtn) joinBtn.addEventListener('click', () => {
            const code = document.getElementById('room-code-input').value.trim();
            if (code.length === 5) {
                this.joinRoom(code);
            } else {
                alert("Room code must be 5 characters.");
            }
        });
        if (leaveBtn) leaveBtn.addEventListener('click', () => this.leaveRoom());

        // Call Controls
        const videoBtn = document.getElementById('video-call-btn');
        const voiceBtn = document.getElementById('voice-call-btn');
        
        if (videoBtn) videoBtn.addEventListener('click', () => {
             if (this.currentRoomId) Call.startCall('video');
        });
        if (voiceBtn) voiceBtn.addEventListener('click', () => {
             if (this.currentRoomId) Call.startCall('audio');
        });

        // Chat Controls
        const msgForm = document.getElementById('message-form');
        if (msgForm) {
            msgForm.addEventListener('submit', (e) => {
                e.preventDefault();
                this.sendMessage();
            });
        }

        // Image Handling
        const imageBtn = document.getElementById('image-btn');
        const imageInput = document.getElementById('image-input');
        if (imageBtn && imageInput) {
            imageBtn.addEventListener('click', () => imageInput.click());
            imageInput.addEventListener('change', (e) => this.handleImageUpload(e));
        }

        // Voice Handling
        const micBtn = document.getElementById('mic-btn');
        const cancelRecBtn = document.getElementById('cancel-recording-btn');
        const sendRecBtn = document.getElementById('send-recording-btn');

        if (micBtn) micBtn.addEventListener('click', () => this.startRecording());
        if (cancelRecBtn) cancelRecBtn.addEventListener('click', () => this.cancelRecording());
        if (sendRecBtn) sendRecBtn.addEventListener('click', () => this.stopAndSendRecording());

        // Admin/Group Info Controls
        const groupInfoBtn = document.getElementById('group-info-btn');
        const closeGroupInfoBtn = document.getElementById('close-group-info');
        const reportGroupBtn = document.getElementById('report-group-btn');
        const groupPhotoInput = document.getElementById('group-photo-input');
        const editPhotoBtn = document.getElementById('edit-photo-btn');

        if (groupInfoBtn) groupInfoBtn.addEventListener('click', () => this.showGroupInfo());
        if (closeGroupInfoBtn) closeGroupInfoBtn.addEventListener('click', () => {
            document.getElementById('group-info-overlay').classList.add('hidden');
        });
        if (reportGroupBtn) reportGroupBtn.addEventListener('click', () => this.reportGroup());
        if (editPhotoBtn) editPhotoBtn.addEventListener('click', () => {
             // Only admin can click technically, but we check logic inside change handler too or just hide btn
             // Handled by UI showing/hiding logic
        });
        if (groupPhotoInput) groupPhotoInput.addEventListener('change', (e) => this.handleGroupPhotoUpdate(e));
    },

    generateRoomCode() {
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        let code = '';
        for (let i = 0; i < 5; i++) {
            code += chars.charAt(Math.floor(Math.random() * chars.length));
        }
        return code;
    },

    async createRoom() {
        if (!auth.currentUser) {
            alert("You must be logged in.");
            return;
        }
        const roomCode = this.generateRoomCode();
        const roomName = document.getElementById('new-room-name').value.trim() || 'Unnamed Room';
        const roomPass = document.getElementById('new-room-password').value.trim();
        
        try {
            await setDoc(doc(db, "rooms", roomCode), {
                createdAt: serverTimestamp(),
                createdBy: auth.currentUser.uid,
                name: roomName,
                password: roomPass,
                admins: [auth.currentUser.uid],
                members: [auth.currentUser.uid],
                kickedUsers: [],
                reports: [],
                reportCount: 0,
                isBanned: false,
                banCount: 0,
                photoURL: 'https://via.placeholder.com/100'
            });
            alert(`Room Created! Code: ${roomCode}`);
            this.joinRoom(roomCode);
        } catch (e) {
            console.error("Error creating room: ", e);
            alert("Could not create room. Check console/permissions.");
        }
    },

    async joinRoom(roomCode) {
        if (!auth.currentUser) return;
        
        // Fetch room data first to check bans/kicks
        const roomRef = doc(db, "rooms", roomCode);
        let roomSnap;
        try {
            roomSnap = await getDoc(roomRef);
        } catch (e) {
            console.error("Error fetching room:", e);
            alert("Error accessing room.");
            return;
        }

        if (!roomSnap.exists()) {
            alert("Room does not exist.");
            return;
        }

        const roomData = roomSnap.data();

        // 1. Check if Banned
        if (roomData.isBanned) {
            // Check if user is admin (was admin before ban)
            const isAdmin = roomData.admins.includes(auth.currentUser.uid);
            
            if (isAdmin && roomData.banCount < 2) {
                if (confirm("This group was banned due to reports. As an Admin, you can restore it (Strike 1/2). Restore now?")) {
                    await updateDoc(roomRef, {
                        isBanned: false,
                        reports: [],
                        reportCount: 0
                    });
                    alert("Group restored.");
                    // Proceed to join
                } else {
                    return;
                }
            } else {
                alert("This group has been banned/removed due to reports.");
                return;
            }
        }

        // 2. Check if Kicked
        if (roomData.kickedUsers && roomData.kickedUsers.includes(auth.currentUser.uid)) {
            alert("You have been kicked from this group.");
            return;
        }

        // 3. Add to members if not present
        if (!roomData.members.includes(auth.currentUser.uid)) {
            await updateDoc(roomRef, {
                members: arrayUnion(auth.currentUser.uid)
            });
        }
        
        this.currentRoomId = roomCode;
        UI.updateRoomInfo(roomCode);
        UI.showScreen('chat');
        this.subscribeToMessages(roomCode);
        this.subscribeToRoomData(roomCode); // Listen for kicks/bans while in room
        
        // Initialize Call Module
        Call.init(roomCode);
    },

    leaveRoom() {
        if (this.currentRoomId) {
            // Optional: Remove from members list? 
            // Usually "leaving" means just exiting UI, but for a group chat "leaving" might mean removing membership.
            // For now, let's keep it simple: just stop listening.
            // But if we want to support "re-joining", we leave them in members?
            // Let's remove them from members to keep the list clean for the Admin view.
            /* 
            // Uncomment to remove from members list on leave
            const roomRef = doc(db, "rooms", this.currentRoomId);
            updateDoc(roomRef, {
                members: arrayRemove(auth.currentUser.uid)
            }).catch(e => console.error("Error removing member:", e));
            */
        }

        if (this.unsubscribe) {
            this.unsubscribe();
            this.unsubscribe = null;
        }
        if (this.roomUnsubscribe) {
            this.roomUnsubscribe();
            this.roomUnsubscribe = null;
        }
        this.currentRoomId = null;
        this.isAdmin = false;
        document.getElementById('chat-messages').innerHTML = '';
        UI.showScreen('room');
    },

    subscribeToRoomData(roomCode) {
        if (this.roomUnsubscribe) this.roomUnsubscribe();

        const roomRef = doc(db, "rooms", roomCode);
        this.roomUnsubscribe = onSnapshot(roomRef, (doc) => {
            if (!doc.exists()) {
                alert("Room deleted.");
                this.leaveRoom();
                return;
            }

            const data = doc.data();
            
            // Check if I got kicked while in room
            if (data.kickedUsers && data.kickedUsers.includes(auth.currentUser.uid)) {
                alert("You have been kicked by an admin.");
                this.leaveRoom();
                return;
            }

            // Check if banned
            if (data.isBanned) {
                alert("This group has been banned.");
                this.leaveRoom();
                return;
            }

            // Update local admin status
            this.isAdmin = data.admins && data.admins.includes(auth.currentUser.uid);
            
            // Update UI if Group Info is open
            if (!document.getElementById('group-info-overlay').classList.contains('hidden')) {
                this.renderGroupInfo(data);
            }
        });
    },

    async showGroupInfo() {
        if (!this.currentRoomId) return;
        
        const overlay = document.getElementById('group-info-overlay');
        overlay.classList.remove('hidden');
        overlay.style.display = 'flex';

        // Fetch latest data
        const roomRef = doc(db, "rooms", this.currentRoomId);
        const snapshot = await getDoc(roomRef);
        if (snapshot.exists()) {
            this.renderGroupInfo(snapshot.data());
        }
    },

    renderGroupInfo(data) {
        document.getElementById('info-room-name').textContent = data.name;
        document.getElementById('info-room-code').textContent = `Code: ${this.currentRoomId}`;
        document.getElementById('info-member-count').textContent = `${data.members.length} members`;
        document.getElementById('group-photo').src = data.photoURL || 'https://via.placeholder.com/100';

        // Show/Hide Edit Photo Btn
        const editPhotoBtn = document.getElementById('edit-photo-btn');
        if (this.isAdmin) {
            editPhotoBtn.classList.remove('hidden');
        } else {
            editPhotoBtn.classList.add('hidden');
        }

        // Render Members
        const memberList = document.getElementById('member-list');
        memberList.innerHTML = '';
        
        data.members.forEach(uid => {
            const isMe = uid === auth.currentUser.uid;
            const isMemberAdmin = data.admins.includes(uid);
            
            const div = document.createElement('div');
            div.className = 'member-item';
            
            let actionsHtml = '';
            if (this.isAdmin && !isMe) {
                // If I am admin, I can kick others and promote others
                // But usually admins can't kick other admins unless they are the Owner?
                // Requirements: "admin can do things like, kick members"
                
                actionsHtml += `
                    <div class="member-actions">
                        ${!isMemberAdmin ? `<button class="action-btn" onclick="window.promoteUser('${uid}')">Make Admin</button>` : ''}
                        <button class="action-btn kick" onclick="window.kickUser('${uid}')">Kick</button>
                    </div>
                `;
            }

            div.innerHTML = `
                <div class="member-info">
                    <div class="member-avatar">${uid.substring(0,2).toUpperCase()}</div>
                    <span class="member-name">
                        ${isMe ? 'You' : (uid === data.createdBy ? 'Owner' : 'User')} 
                        ${isMemberAdmin ? '<span class="admin-badge">Admin</span>' : ''}
                    </span>
                </div>
                ${actionsHtml}
            `;
            memberList.appendChild(div);
        });

        // Render Kicked Users (Admin Only)
        const kickedSection = document.getElementById('kicked-section');
        const kickedList = document.getElementById('kicked-list');
        
        if (this.isAdmin) {
            kickedSection.classList.remove('hidden');
            kickedList.innerHTML = '';
            if (data.kickedUsers && data.kickedUsers.length > 0) {
                data.kickedUsers.forEach(uid => {
                    const div = document.createElement('div');
                    div.className = 'kicked-item';
                    div.innerHTML = `
                        <span>User (${uid.substring(0,5)}...)</span>
                        <button class="restore-btn" onclick="window.unbanUser('${uid}')">Allow Re-entry</button>
                    `;
                    kickedList.appendChild(div);
                });
            } else {
                kickedList.innerHTML = '<div style="color:#666; font-style:italic;">No kicked users</div>';
            }
        } else {
            kickedSection.classList.add('hidden');
        }
    },

    async handleGroupPhotoUpdate(e) {
        if (!this.isAdmin || !this.currentRoomId) return;
        const file = e.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onloadend = async () => {
            const base64String = reader.result;
            // Simple size check
            if (base64String.length > 500000) { // 500KB limit
                alert("Image too large for profile.");
                return;
            }

            try {
                const roomRef = doc(db, "rooms", this.currentRoomId);
                await updateDoc(roomRef, {
                    photoURL: base64String
                });
                alert("Group photo updated!");
            } catch (err) {
                console.error("Error updating photo:", err);
            }
        };
        reader.readAsDataURL(file);
    },

    async reportGroup() {
        if (!this.currentRoomId) return;
        if (confirm("Are you sure you want to report this group? If 4 people report it, it will be banned.")) {
            const roomRef = doc(db, "rooms", this.currentRoomId);
            try {
                // Check if already reported
                const snapshot = await getDoc(roomRef);
                const data = snapshot.data();
                if (data.reports && data.reports.includes(auth.currentUser.uid)) {
                    alert("You have already reported this group.");
                    return;
                }

                await updateDoc(roomRef, {
                    reports: arrayUnion(auth.currentUser.uid),
                    reportCount: increment(1)
                });

                // Check count after update
                const newSnap = await getDoc(roomRef);
                if (newSnap.data().reportCount >= 4) {
                    await updateDoc(roomRef, {
                        isBanned: true,
                        banCount: increment(1)
                    });
                    alert("This group has been banned due to multiple reports.");
                    this.leaveRoom();
                } else {
                    alert("Report submitted.");
                }
            } catch (e) {
                console.error("Error reporting group:", e);
            }
        }
    },

    subscribeToMessages(roomCode) {
        if (this.unsubscribe) {
            this.unsubscribe();
        }

        console.log(`Subscribing to messages in room: ${roomCode}`);
        const q = query(
            collection(db, "rooms", roomCode, "messages"), 
            orderBy("createdAt", "asc")
        );
        
        this.unsubscribe = onSnapshot(q, (snapshot) => {
             console.log(`Snapshot received! Docs: ${snapshot.size}`);
             const chatBox = document.getElementById('chat-messages');
             
             if (snapshot.empty) {
                 console.log("Snapshot is empty.");
             }

             snapshot.docChanges().forEach((change) => {
                if (change.type === "added") {
                    console.log("New message added:", change.doc.data());
                    const msg = change.doc.data();
                    const msgEl = this.createMessageElement(msg, change.doc.id);
                    chatBox.appendChild(msgEl);
                    chatBox.scrollTop = chatBox.scrollHeight;
                }
             });
        }, (error) => {
            console.error("Snapshot Error:", error);
            if (error.code === 'failed-precondition') {
                alert("Database Error: Requires an Index. Check console for link.");
            } else if (error.code === 'permission-denied') {
                alert("Database Error: Permission Denied. Check Rules.");
            }
        });
    },

    createMessageElement(data, id) {
        const isMine = auth.currentUser && data.uid === auth.currentUser.uid;
        const div = document.createElement('div');
        div.className = `message ${isMine ? 'mine' : 'theirs'}`;
        
        let content = '';
        if (data.type === 'text') {
            content = `<p>${this.escapeHtml(data.content)}</p>`;
        } else if (data.type === 'image') {
            content = `<img src="${data.content}" alt="Image" />`;
        } else if (data.type === 'audio') {
            content = `<audio controls src="${data.content}"></audio>`;
        }

        const time = data.createdAt ? new Date(data.createdAt.seconds * 1000).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'}) : '...';
        const sender = data.email ? data.email.split('@')[0] : 'Anon';

        div.innerHTML = `
            <span class="sender">${sender}</span>
            ${content}
            <span class="timestamp">${time}</span>
        `;
        return div;
    },

    async sendMessage() {
        const input = document.getElementById('message-input');
        const text = input.value.trim();
        
        if (!auth.currentUser) {
            console.error("SendMessage Failed: No User");
            alert("Error: You appear to be logged out. Please re-login.");
            return;
        }
        if (!this.currentRoomId) {
            console.error("SendMessage Failed: No Room ID");
            alert("Error: You are not in a room. Please rejoin.");
            return;
        }
        if (!text) return;

        try {
            console.log(`Sending message to rooms/${this.currentRoomId}/messages`);
            await addDoc(collection(db, "rooms", this.currentRoomId, "messages"), {
                type: 'text',
                content: text,
                uid: auth.currentUser.uid,
                email: auth.currentUser.email,
                createdAt: serverTimestamp()
            });
            console.log("Message sent successfully");
            input.value = '';
        } catch (e) {
            console.error("Error sending message: ", e);
            if (e.code === 'permission-denied') {
                alert("PERMISSION ERROR: Message not sent.\n\nDid you set Firestore to 'Test Mode'?\nGo to Firebase Console > Firestore > Rules and allow read/write.");
            } else {
                alert(`Error sending message: ${e.message}`);
            }
        }
    },

    handleImageUpload(e) {
        const file = e.target.files[0];
        if (!file || !this.currentRoomId) return;

        const reader = new FileReader();
        reader.onloadend = async () => {
            const base64String = reader.result;
            if (file.size > 700000) {
                alert("Image too large (Max 700KB for Base64 storage).");
                return;
            }

            try {
                await addDoc(collection(db, "rooms", this.currentRoomId, "messages"), {
                    type: 'image',
                    content: base64String,
                    uid: auth.currentUser.uid,
                    email: auth.currentUser.email,
                    createdAt: serverTimestamp()
                });
            } catch (error) {
                console.error("Error uploading image: ", error);
                alert("Failed to send image.");
            }
        };
        reader.readAsDataURL(file);
        e.target.value = ''; // Reset input
    },

    // Voice Logic
    async startRecording() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            alert("Audio recording not supported on this browser/context.");
            return;
        }

        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            this.mediaRecorder = new MediaRecorder(stream);
            this.audioChunks = [];

            this.mediaRecorder.addEventListener("dataavailable", event => {
                this.audioChunks.push(event.data);
            });

            this.mediaRecorder.start();
            UI.toggleRecordingOverlay(true);
        } catch (err) {
            console.error("Error accessing microphone:", err);
            alert("Microphone access denied or not available.");
        }
    },

    cancelRecording() {
        if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
            this.mediaRecorder.stop();
        }
        this.stopStream();
        UI.toggleRecordingOverlay(false);
        this.audioChunks = [];
    },

    stopAndSendRecording() {
        if (!this.mediaRecorder || !this.currentRoomId) return;

        this.mediaRecorder.addEventListener("stop", async () => {
            const audioBlob = new Blob(this.audioChunks, { type: 'audio/webm' });
            this.stopStream();
            UI.toggleRecordingOverlay(false);

            // Convert to Base64
            const reader = new FileReader();
            reader.readAsDataURL(audioBlob);
            reader.onloadend = async () => {
                const base64Audio = reader.result;
                 if (base64Audio.length > 1000000) {
                    alert("Audio recording too long for Base64 storage.");
                    return;
                }
                
                try {
                    await addDoc(collection(db, "rooms", this.currentRoomId, "messages"), {
                        type: 'audio',
                        content: base64Audio,
                        uid: auth.currentUser.uid,
                        email: auth.currentUser.email,
                        createdAt: serverTimestamp()
                    });
                } catch (e) {
                    console.error("Error sending audio:", e);
                }
            };
        });

        this.mediaRecorder.stop();
    },

    stopStream() {
        if (this.mediaRecorder && this.mediaRecorder.stream) {
            this.mediaRecorder.stream.getTracks().forEach(track => track.stop());
        }
    },

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
};

// Global functions for HTML onclick events
window.kickUser = async (uid) => {
    if (!Chat.currentRoomId) return;
    if (confirm("Kick this user?")) {
        const roomRef = doc(db, "rooms", Chat.currentRoomId);
        try {
            await updateDoc(roomRef, {
                members: arrayRemove(uid),
                kickedUsers: arrayUnion(uid)
            });
            alert("User kicked.");
        } catch (e) {
            console.error("Error kicking user:", e);
        }
    }
};

window.promoteUser = async (uid) => {
    if (!Chat.currentRoomId) return;
    if (confirm("Make this user an Admin?")) {
        const roomRef = doc(db, "rooms", Chat.currentRoomId);
        try {
            await updateDoc(roomRef, {
                admins: arrayUnion(uid)
            });
            alert("User promoted to Admin.");
        } catch (e) {
            console.error("Error promoting user:", e);
        }
    }
};

window.unbanUser = async (uid) => {
    if (!Chat.currentRoomId) return;
    if (confirm("Allow this user to re-enter?")) {
        const roomRef = doc(db, "rooms", Chat.currentRoomId);
        try {
            await updateDoc(roomRef, {
                kickedUsers: arrayRemove(uid)
            });
            alert("User unbanned.");
        } catch (e) {
            console.error("Error unbanning user:", e);
        }
    }
};

Chat.init();
