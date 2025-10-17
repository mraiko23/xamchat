const token = localStorage.getItem('token');
const userId = localStorage.getItem('userId');

if (!token || !userId) {
  window.location.href = '/';
}

// Get call parameters from URL
const urlParams = new URLSearchParams(window.location.search);
const callId = urlParams.get('callId');
const callType = urlParams.get('type');

if (!callId) {
  alert('Invalid call link');
  window.close();
}

// Initialize elements
const socket = io({
  auth: {
    token: token
  }
});

const localVideo = document.getElementById('localVideo');
const remoteVideo = document.getElementById('remoteVideo');
// Separate audio element to ensure audio plays even when video is hidden or autoplay blocked
let remoteAudio = document.getElementById('remoteAudio');
if (!remoteAudio) {
  remoteAudio = document.createElement('audio');
  remoteAudio.id = 'remoteAudio';
  remoteAudio.autoplay = true;
  document.body.appendChild(remoteAudio);
}
const callWaiting = document.getElementById('callWaiting');
const callStatus = document.getElementById('callStatus');

// Control buttons
const muteBtn = document.getElementById('muteBtn');
const videoBtn = document.getElementById('videoBtn');
const endCallBtn = document.getElementById('endCallBtn');
const addParticipantBtn = document.getElementById('addParticipantBtn');
const shareLinkBtn = document.getElementById('shareLinkBtn');

// Modals
const addParticipantModal = document.getElementById('addParticipantModal');
const shareLinkModal = document.getElementById('shareLinkModal');
const participantUsername = document.getElementById('participantUsername');
const callLinkInput = document.getElementById('callLinkInput');

// WebRTC variables
let localStream;
// Support multiple peer connections (one per remote participant) for group calls
let peerConnections = {}; // { socketId: RTCPeerConnection }
let isMuted = false;
let isVideoOff = false;
let currentCall = JSON.parse(localStorage.getItem('currentCall') || '{}');

// ICE servers for WebRTC
const iceServers = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ]
};

// Initialize call
async function initCall() {
  try {
    // Get user media
    const constraints = {
      audio: true,
      video: callType === 'video'
    };

    localStream = await navigator.mediaDevices.getUserMedia(constraints);
    localVideo.srcObject = localStream;

    // Create local stream and add tracks to any future peer connections
    // We'll create peer connections lazily when remote participants are known

    // Ensure UI shows waiting state until remote tracks arrive
    callWaiting.style.display = (callType === 'voice' || callType === 'video') ? 'block' : 'none';

    console.log('initCall: local stream acquired, ready to join call', { callId, callType });

    // Join call room
    socket.emit('joinCall', { callId });

    // Update UI based on call type
    if (callType === 'voice') {
      localVideo.style.display = 'none';
      remoteVideo.style.display = 'none';
      callWaiting.style.display = 'block';
    }

  } catch (error) {
    console.error('Error initializing call:', error);
    alert('Could not access camera/microphone');
  }
}

// Control functions
muteBtn.addEventListener('click', () => {
  isMuted = !isMuted;
  localStream.getAudioTracks().forEach(track => {
    track.enabled = !isMuted;
  });
  muteBtn.textContent = isMuted ? '🔇' : '🎤';
});

videoBtn.addEventListener('click', () => {
  if (callType === 'video') {
    isVideoOff = !isVideoOff;
    localStream.getVideoTracks().forEach(track => {
      track.enabled = !isVideoOff;
    });
    videoBtn.textContent = isVideoOff ? '📷' : '📹';
  }
});

endCallBtn.addEventListener('click', () => {
  endCall();
});

addParticipantBtn.addEventListener('click', () => {
  addParticipantModal.style.display = 'flex';
});

shareLinkBtn.addEventListener('click', () => {
  const callLink = `${window.location.origin}/call.html?callId=${callId}&type=${callType}`;
  callLinkInput.value = callLink;
  shareLinkModal.style.display = 'flex';
});

// Modal controls
document.getElementById('closeModalBtn').addEventListener('click', () => {
  addParticipantModal.style.display = 'none';
});

document.getElementById('closeShareModalBtn').addEventListener('click', () => {
  shareLinkModal.style.display = 'none';
});

document.getElementById('addParticipantConfirmBtn').addEventListener('click', () => {
  const username = participantUsername.value.trim();
  if (username) {
    socket.emit('addParticipant', { callId, username });
    participantUsername.value = '';
    addParticipantModal.style.display = 'none';
  }
});

document.getElementById('copyLinkBtn').addEventListener('click', () => {
  callLinkInput.select();
  document.execCommand('copy');
  alert('Link copied to clipboard');
});

// Socket event handlers
socket.on('callJoined', async (data) => {
  // A participant joined the call. If it's not us, create a peer connection and (if we're already in the call)
  // create an offer to that new participant so they can connect to us.
  try {
    const joinerId = data.participantId || data.initiatorId;
    console.log('callJoined received', data);
    if (!joinerId || joinerId === userId) return;

    // Create RTCPeerConnection for this participant
    const pc = createPeerConnection(joinerId);

    // Create offer from existing participant to the new joiner
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    socket.emit('offer', { callId, offer, to: joinerId });
    console.log('Sent offer to', joinerId);
  } catch (err) {
    console.error('Error handling callJoined:', err);
  }
});

socket.on('offer', async (data) => {
  try {
    const from = data.from;
    console.log('Received offer from', from, data.offer);
    if (!from) return;
    const pc = peerConnections[from] || createPeerConnection(from);
    await pc.setRemoteDescription(new RTCSessionDescription(data.offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit('answer', { callId, answer, to: from });
    console.log('Sent answer to', from);
  } catch (err) {
    console.error('Error handling offer:', err);
  }
});

socket.on('answer', async (data) => {
  try {
    const from = data.from;
    console.log('Received answer from', from);
    const pc = peerConnections[from];
    if (!pc) return console.warn('No peerConnection for', from);
    await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
  } catch (err) {
    console.error('Error handling answer:', err);
  }
});

socket.on('iceCandidate', async (data) => {
  try {
    const from = data.from;
    if (!data.candidate || !from) return;
    const pc = peerConnections[from];
    if (!pc) return console.warn('No peerConnection for candidate from', from);
    await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
    console.log('Added ICE candidate from', from);
  } catch (err) {
    console.error('Error adding ICE candidate:', err);
  }
});

socket.on('participantLeft', (data) => {
  console.log('participantLeft', data);
  const leftId = data.userId;
  if (leftId && peerConnections[leftId]) {
    try {
      peerConnections[leftId].close();
    } catch (e) {}
    delete peerConnections[leftId];
  }
  callStatus.textContent = data.remaining > 0 ? 'Participant left' : 'Waiting';
  if (data.remaining === 0) {
    // No one left, show waiting UI
    callWaiting.style.display = 'block';
    remoteVideo.style.display = 'none';
  }
});

socket.on('participantAdded', (data) => {
  alert(`Participant ${data.username} added to call`);
});

socket.on('callEnded', () => {
  endCall();
});

// End call function
function endCall() {
  if (localStream) {
    localStream.getTracks().forEach(track => track.stop());
  }
  // Close all peer connections
  Object.keys(peerConnections).forEach(k => {
    try { peerConnections[k].close(); } catch (e) {}
    delete peerConnections[k];
  });
  socket.emit('endCall', { callId });
  localStorage.removeItem('currentCall');
  window.close();
}

// Create RTCPeerConnection for a remote userId
function createPeerConnection(remoteUserId) {
  if (peerConnections[remoteUserId]) return peerConnections[remoteUserId];

  const pc = new RTCPeerConnection(iceServers);

  // Add local tracks
  if (localStream) {
    localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
  }

  pc.ontrack = (event) => {
    console.log('ontrack from', remoteUserId, event.streams);
    const incomingStream = event.streams[0];
    if (!incomingStream) return;

    // Attach audio tracks to remoteAudio and video to remoteVideo
    // For multiple participants, aggregate audio tracks into one audio element
    if (!remoteAudio.srcObject) {
      remoteAudio.srcObject = new MediaStream();
    }
    incomingStream.getAudioTracks().forEach(track => {
      remoteAudio.srcObject.addTrack(track);
    });

    // For video, show the latest incoming video
    if (callType === 'video') {
      remoteVideo.srcObject = incomingStream;
      remoteVideo.style.display = 'block';
      callWaiting.style.display = 'none';
    }

    callWaiting.style.display = 'none';
    callStatus.textContent = 'Connected';
  };

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      socket.emit('iceCandidate', { callId, candidate: event.candidate, to: remoteUserId });
    }
  };

  peerConnections[remoteUserId] = pc;
  return pc;
}

// Update call UI with user info
function updateCallUI() {
  const callData = JSON.parse(localStorage.getItem('currentCall') || '{}');
  if (callData.withUser) {
    document.getElementById('callUserName').textContent = callData.withUser.username;
    const avatarDiv = document.getElementById('callUserAvatar');
    if (callData.withUser.avatar) {
      avatarDiv.style.backgroundImage = `url(${callData.withUser.avatar})`;
    } else {
      avatarDiv.textContent = callData.withUser.username.charAt(0).toUpperCase();
    }
    document.getElementById('waitingAvatar').textContent = callData.withUser.username.charAt(0).toUpperCase();
  }
}

// Initialize
updateCallUI();
initCall();

// Handle page unload
window.addEventListener('beforeunload', () => {
  endCall();
});
