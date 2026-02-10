import { db, auth } from './firebase-config.js';
import { 
    doc, 
    setDoc, 
    onSnapshot, 
    updateDoc, 
    deleteDoc,
    collection,
    addDoc,
    getDoc,
    getDocs,
    writeBatch
} from "https://www.gstatic.com/firebasejs/9.23.0/firebase-firestore.js";
import { UI } from './ui.js';

export const Call = {
    peerConnection: null,
    localStream: null,
    remoteStream: null,
    roomUnsubscribe: null,
    callUnsubscribes: [],
    roomId: null,
    callId: null,
    candidateQueue: [],
    
    servers: {
        iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
            { urls: 'stun:stun2.l.google.com:19302' },
            { urls: 'stun:stun3.l.google.com:19302' },
            { urls: 'stun:stun4.l.google.com:19302' }
        ],
        iceCandidatePoolSize: 10,
        bundlePolicy: 'max-bundle'
    },

    async init(roomId) {
        this.roomId = roomId;
        this.callId = 'room-call'; // Simple 1-on-1 per room for this version
        
        // Listen for incoming calls
        const callDoc = doc(db, "rooms", this.roomId, "calls", this.callId);
        this.roomUnsubscribe = onSnapshot(callDoc, (snapshot) => {
            const data = snapshot.data();
            if (data && data.type === 'offer' && !this.peerConnection && data.caller !== auth.currentUser.uid) {
                // Incoming Call
                if (confirm(`Incoming ${data.callType} Call from ${data.callerName}. Accept?`)) {
                    this.answerCall(data.callType);
                }
            }
        });
    },

    async addIncomingCandidate(candidate) {
        if (!this.peerConnection) return;
        
        try {
            // Check if we have a remote description set (signaling state is stable or have-remote-offer/pranswer)
            // But safely, just check if remoteDescription is not null
            if (this.peerConnection.remoteDescription && this.peerConnection.remoteDescription.type) {
                await this.peerConnection.addIceCandidate(candidate);
                console.log("Added ICE candidate immediately");
            } else {
                console.log("Remote description not set yet, queueing candidate");
                this.candidateQueue.push(candidate);
            }
        } catch (e) {
            console.error("Error adding ice candidate:", e);
        }
    },

    async processCandidateQueue() {
        if (!this.peerConnection || this.candidateQueue.length === 0) return;
        
        console.log(`Processing ${this.candidateQueue.length} queued candidates`);
        for (const candidate of this.candidateQueue) {
            try {
                await this.peerConnection.addIceCandidate(candidate);
            } catch (e) {
                console.error("Error processing queued candidate:", e);
            }
        }
        this.candidateQueue = [];
    },

    async startCall(type) {
        if (!this.roomId) return;
        
        if (this.peerConnection) {
            this.peerConnection.close();
            this.peerConnection = null;
        }

        console.log(`Starting ${type} call...`);

        // Clean up previous call data to prevent candidate pollution
        const offerCandidates = collection(db, "rooms", this.roomId, "calls", this.callId, "offerCandidates");
        const answerCandidates = collection(db, "rooms", this.roomId, "calls", this.callId, "answerCandidates");
        
        try {
            const batch = writeBatch(db);
            const offers = await getDocs(offerCandidates);
            const answers = await getDocs(answerCandidates);
            
            offers.forEach(doc => batch.delete(doc.ref));
            answers.forEach(doc => batch.delete(doc.ref));
            
            await batch.commit();
            console.log("Cleaned up previous call candidates");
        } catch (e) {
            console.warn("Cleanup warning:", e);
        }

        this.setupUI(true);
        this.candidateQueue = [];

        // 1. Get User Media
        try {
            this.localStream = await navigator.mediaDevices.getUserMedia({ 
                video: type === 'video', 
                audio: true 
            });
            this.showLocalVideo();
        } catch (err) {
            console.error("Error getting media:", err);
            alert("Could not access camera/microphone.");
            this.endCall();
            return;
        }

        // 2. Create Peer Connection
        this.peerConnection = new RTCPeerConnection(this.servers);
        
        this.peerConnection.onconnectionstatechange = () => {
            console.log("Connection State:", this.peerConnection.connectionState);
            if (this.peerConnection.connectionState === 'failed') {
                console.warn("Connection failed, consider restarting...");
            }
        };

        // 3. Add Tracks
        this.localStream.getTracks().forEach(track => {
            this.peerConnection.addTrack(track, this.localStream);
        });

        // 4. Handle ICE Candidates
        this.peerConnection.onicecandidate = async (event) => {
            if (event.candidate) {
                const candidatesCol = collection(db, "rooms", this.roomId, "calls", this.callId, "offerCandidates");
                await addDoc(candidatesCol, event.candidate.toJSON());
            }
        };

        // 5. Create Offer
        const offer = await this.peerConnection.createOffer();
        await this.peerConnection.setLocalDescription(offer);

        // 6. Save Offer to Firestore
        const callDoc = doc(db, "rooms", this.roomId, "calls", this.callId);
        await setDoc(callDoc, {
            type: 'offer',
            callType: type,
            caller: auth.currentUser.uid,
            callerName: auth.currentUser.email.split('@')[0],
            sdp: offer.sdp,
            offerType: offer.type
        });

        // 7. Listen for Answer
        const unsubCall = onSnapshot(callDoc, (snapshot) => {
            const data = snapshot.data();
            if (!this.peerConnection || !data) return;
            
            if (data.type === 'answer' && !this.peerConnection.currentRemoteDescription) {
                const answerDescription = new RTCSessionDescription({ type: data.answerType, sdp: data.sdp });
                this.peerConnection.setRemoteDescription(answerDescription)
                    .then(() => {
                        this.processCandidateQueue();
                    })
                    .catch(e => console.error("Error setting remote description:", e));
            }
        });
        this.callUnsubscribes.push(unsubCall);

        // 8. Listen for Remote ICE Candidates
        const answerCandidates = collection(db, "rooms", this.roomId, "calls", this.callId, "answerCandidates");
        const unsubCandidates = onSnapshot(answerCandidates, (snapshot) => {
            snapshot.docChanges().forEach((change) => {
                if (change.type === 'added') {
                    try {
                        const candidateData = change.doc.data();
                        const candidate = new RTCIceCandidate(candidateData);
                        this.addIncomingCandidate(candidate);
                    } catch (e) {
                        console.error("Error parsing candidate:", e);
                    }
                }
            });
        });
        this.callUnsubscribes.push(unsubCandidates);

        // 9. Handle Remote Stream
        this.peerConnection.ontrack = (event) => {
            console.log("Track received:", event.streams[0]);
            if (event.streams && event.streams[0]) {
                this.remoteStream = event.streams[0];
                this.showRemoteVideo();
            } else {
                // Fallback if stream is not grouped (unlikely in modern WebRTC but possible)
                if (!this.remoteStream) {
                    this.remoteStream = new MediaStream();
                }
                this.remoteStream.addTrack(event.track);
                this.showRemoteVideo();
            }
        };
    },

    async answerCall(type) {
        if (this.peerConnection) {
            this.peerConnection.close();
            this.peerConnection = null;
        }

        console.log("Answering call...");
        this.setupUI(false);
        this.candidateQueue = [];

        const callDoc = doc(db, "rooms", this.roomId, "calls", this.callId);
        const callData = (await getDoc(callDoc)).data();

        // 2. Create Peer Connection
        // NOTE: In answerCall, we create a new PC, so we need listeners here too
        this.peerConnection = new RTCPeerConnection(this.servers);

        this.peerConnection.onconnectionstatechange = () => {
            console.log("Connection State:", this.peerConnection.connectionState);
        };

        // 1. Get User Media
        try {
            this.localStream = await navigator.mediaDevices.getUserMedia({ 
                video: type === 'video', 
                audio: true 
            });
            this.showLocalVideo();
        } catch (err) {
             console.error("Error getting media:", err);
             return;
        }

        // 2. Add Tracks
        this.localStream.getTracks().forEach(track => {
            this.peerConnection.addTrack(track, this.localStream);
        });

        // 3. Handle ICE Candidates
        this.peerConnection.onicecandidate = async (event) => {
            if (event.candidate) {
                const candidatesCol = collection(db, "rooms", this.roomId, "calls", this.callId, "answerCandidates");
                await addDoc(candidatesCol, event.candidate.toJSON());
            }
        };

        // 4. Set Remote Description (Offer)
        const offerDescription = new RTCSessionDescription({ type: callData.offerType, sdp: callData.sdp });
        await this.peerConnection.setRemoteDescription(offerDescription);
        
        // Safety: Process any candidates that might have been queued during setup
        this.processCandidateQueue();
        
        // 5. Create Answer
        const answer = await this.peerConnection.createAnswer();
        await this.peerConnection.setLocalDescription(answer);

        // 6. Save Answer
        await updateDoc(callDoc, {
            type: 'answer',
            answerType: answer.type,
            sdp: answer.sdp,
            callee: auth.currentUser.uid
        });

        // 7. Listen for Remote ICE Candidates
        const offerCandidates = collection(db, "rooms", this.roomId, "calls", this.callId, "offerCandidates");
        const unsubCandidates = onSnapshot(offerCandidates, (snapshot) => {
            snapshot.docChanges().forEach((change) => {
                if (change.type === 'added') {
                    try {
                        const candidateData = change.doc.data();
                        const candidate = new RTCIceCandidate(candidateData);
                        this.addIncomingCandidate(candidate);
                    } catch (e) {
                        console.error("Error parsing candidate:", e);
                    }
                }
            });
        });
        this.callUnsubscribes.push(unsubCandidates);

        // 8. Handle Remote Stream
        this.peerConnection.ontrack = (event) => {
            console.log("Track received:", event.streams[0]);
            if (event.streams && event.streams[0]) {
                this.remoteStream = event.streams[0];
                this.showRemoteVideo();
            } else {
                if (!this.remoteStream) {
                    this.remoteStream = new MediaStream();
                }
                this.remoteStream.addTrack(event.track);
                this.showRemoteVideo();
            }
        };
    },

    async endCall() {
        // Clean up listeners
        this.callUnsubscribes.forEach(unsub => unsub());
        this.callUnsubscribes = [];

        if (this.localStream) {
            this.localStream.getTracks().forEach(track => track.stop());
        }
        if (this.peerConnection) {
            this.peerConnection.close();
        }
        
        this.peerConnection = null;
        this.localStream = null;
        this.remoteStream = null;
        this.candidateQueue = [];

        // Clean up UI
        document.getElementById('call-overlay').classList.add('hidden');
        document.getElementById('call-overlay').style.display = 'none';

        // Clean up Firestore
        if (this.roomId) {
            try {
                const callDoc = doc(db, "rooms", this.roomId, "calls", this.callId);
                await deleteDoc(callDoc); 
            } catch (e) {
                console.log("Call ended.");
            }
        }
    },

    setupUI(isCaller) {
        const overlay = document.getElementById('call-overlay');
        overlay.classList.remove('hidden');
        overlay.style.display = 'flex';
        
        document.getElementById('hangup-btn').onclick = () => this.endCall();
    },

    showLocalVideo() {
        const localVideo = document.getElementById('local-video');
        if (localVideo) {
            localVideo.srcObject = this.localStream;
        }
    },

    showRemoteVideo() {
        const remoteVideo = document.getElementById('remote-video');
        if (remoteVideo) {
            remoteVideo.srcObject = this.remoteStream;
            remoteVideo.play().catch(e => console.error("Error playing remote video:", e));
        }
    }
};
