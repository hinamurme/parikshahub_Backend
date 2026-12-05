-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "admitcard";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "application";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "department";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "exam";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "identity";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "notification";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "payment";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "platform";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "result";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "scanning";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "scoring";

-- CreateEnum
CREATE TYPE "identity"."OtpPurpose" AS ENUM ('PHONE_VERIFICATION', 'PASSWORD_RESET');

-- CreateEnum
CREATE TYPE "application"."Gender" AS ENUM ('MALE', 'FEMALE', 'OTHER');

-- CreateEnum
CREATE TYPE "application"."Category" AS ENUM ('UR', 'OBC', 'SC', 'ST', 'EWS');

-- CreateEnum
CREATE TYPE "application"."DocumentType" AS ENUM ('ID_PROOF', 'EDUCATION_CERTIFICATE', 'CATEGORY_CERTIFICATE', 'DISABILITY_CERTIFICATE', 'SIGNATURE');

-- CreateEnum
CREATE TYPE "application"."ApplicationStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'PAID', 'FEE_WAIVED', 'SEAT_ALLOCATED', 'ADMIT_CARD_ISSUED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "payment"."PaymentPurpose" AS ENUM ('APPLICATION_FEE', 'OBJECTION_FEE');

-- CreateEnum
CREATE TYPE "payment"."PaymentStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'WAIVED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "payment"."AttemptStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED', 'TIMED_OUT');

-- CreateEnum
CREATE TYPE "payment"."RefundReason" AS ENUM ('OBJECTION_UPHELD', 'DUPLICATE_CHARGE', 'MANUAL');

-- CreateEnum
CREATE TYPE "payment"."RefundStatus" AS ENUM ('PENDING', 'PROCESSED', 'FAILED');

-- CreateEnum
CREATE TYPE "payment"."LedgerEntryType" AS ENUM ('CHARGE', 'REFUND');

-- CreateEnum
CREATE TYPE "exam"."ExamStatus" AS ENUM ('DRAFT', 'OPEN', 'CLOSED', 'ALLOCATED');

-- CreateEnum
CREATE TYPE "exam"."CentreStatus" AS ENUM ('ACTIVE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "exam"."AllocationStatus" AS ENUM ('AWAITING_PAYMENT', 'ELIGIBLE', 'ALLOCATED', 'UNALLOCATED', 'NEEDS_REALLOCATION');

-- CreateEnum
CREATE TYPE "exam"."ScribeStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "admitcard"."AdmitCardStatus" AS ENUM ('ACTIVE', 'INVALIDATED');

-- CreateEnum
CREATE TYPE "admitcard"."CardVersionStatus" AS ENUM ('QUEUED', 'GENERATING', 'GENERATED', 'FAILED', 'SUPERSEDED', 'INVALIDATED');

-- CreateEnum
CREATE TYPE "scanning"."BatchStatus" AS ENUM ('UPLOADING', 'COMPLETED');

-- CreateEnum
CREATE TYPE "scanning"."SheetStatus" AS ENUM ('RECEIVED', 'ACCEPTED', 'NEEDS_REVIEW', 'REJECTED');

-- CreateEnum
CREATE TYPE "scanning"."ReviewReason" AS ENUM ('CORRUPT_IMAGE', 'ATTENDANCE_MISMATCH', 'DUPLICATE_ROLL_NUMBER');

-- CreateEnum
CREATE TYPE "scanning"."ReviewStatus" AS ENUM ('OPEN', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "scanning"."AttendanceStatus" AS ENUM ('PRESENT', 'ABSENT');

-- CreateEnum
CREATE TYPE "scoring"."KeyVersionStatus" AS ENUM ('DRAFT', 'PROVISIONAL', 'FINAL', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "scoring"."ObjectionStatus" AS ENUM ('PAYMENT_PENDING', 'SUBMITTED', 'UPHELD', 'REJECTED');

-- CreateEnum
CREATE TYPE "scoring"."ScoringJobType" AS ENUM ('INITIAL', 'RESCORE');

-- CreateEnum
CREATE TYPE "scoring"."JobStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "result"."RevisionStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'PUBLISHED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "notification"."Channel" AS ENUM ('SMS', 'WHATSAPP');

-- CreateEnum
CREATE TYPE "notification"."NotificationStatus" AS ENUM ('QUEUED', 'SENDING', 'AWAITING_DELIVERY', 'DELIVERED', 'FAILED');

-- CreateEnum
CREATE TYPE "department"."DeliveryStatus" AS ENUM ('PENDING', 'SENDING', 'DELIVERED', 'FAILED');

-- CreateTable
CREATE TABLE "platform"."OutboxEvent" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "eventVersion" INTEGER NOT NULL DEFAULT 1,
    "correlationId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,

    CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform"."ProcessedEvent" (
    "consumer" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedEvent_pkey" PRIMARY KEY ("consumer","eventId")
);

-- CreateTable
CREATE TABLE "platform"."AuditLog" (
    "id" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "actorId" TEXT,
    "actorRole" TEXT,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."User" (
    "id" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "phoneVerifiedAt" TIMESTAMP(3),
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."Role" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."Permission" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,

    CONSTRAINT "Permission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity"."RolePermission" (
    "roleId" INTEGER NOT NULL,
    "permissionId" INTEGER NOT NULL,

    CONSTRAINT "RolePermission_pkey" PRIMARY KEY ("roleId","permissionId")
);

-- CreateTable
CREATE TABLE "identity"."UserRole" (
    "userId" TEXT NOT NULL,
    "roleId" INTEGER NOT NULL,
    "scopeId" TEXT,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserRole_pkey" PRIMARY KEY ("userId","roleId")
);

-- CreateTable
CREATE TABLE "identity"."OtpVerification" (
    "id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "purpose" "identity"."OtpPurpose" NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OtpVerification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application"."Candidate" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "fatherName" TEXT,
    "dateOfBirth" DATE NOT NULL,
    "gender" "application"."Gender" NOT NULL,
    "category" "application"."Category" NOT NULL,
    "isPwd" BOOLEAN NOT NULL DEFAULT false,
    "disabilityType" TEXT,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Candidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application"."CandidateAddress" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "line1" TEXT NOT NULL,
    "line2" TEXT,
    "city" TEXT NOT NULL,
    "districtCode" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "pincode" TEXT NOT NULL,

    CONSTRAINT "CandidateAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application"."CandidatePhoto" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CandidatePhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application"."CandidateDocument" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "type" "application"."DocumentType" NOT NULL,
    "storageKey" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CandidateDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application"."CandidateApplication" (
    "id" TEXT NOT NULL,
    "applicationNumber" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "status" "application"."ApplicationStatus" NOT NULL DEFAULT 'DRAFT',
    "needsScribe" BOOLEAN NOT NULL DEFAULT false,
    "needsGroundFloor" BOOLEAN NOT NULL DEFAULT false,
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CandidateApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application"."CandidatePreference" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "preferenceOrder" INTEGER NOT NULL,
    "districtCode" TEXT NOT NULL,

    CONSTRAINT "CandidatePreference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment"."Payment" (
    "id" TEXT NOT NULL,
    "purpose" "payment"."PaymentPurpose" NOT NULL,
    "referenceId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "status" "payment"."PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "succeededAttemptId" TEXT,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment"."PaymentAttempt" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "gatewayOrderId" TEXT NOT NULL,
    "gatewayPaymentId" TEXT,
    "amountPaise" INTEGER NOT NULL,
    "status" "payment"."AttemptStatus" NOT NULL DEFAULT 'PENDING',
    "failureReason" TEXT,
    "lastCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment"."PaymentCallback" (
    "id" TEXT NOT NULL,
    "gatewayEventId" TEXT NOT NULL,
    "attemptId" TEXT,
    "gatewayOrderId" TEXT NOT NULL,
    "gatewayStatus" TEXT NOT NULL,
    "signatureValid" BOOLEAN NOT NULL,
    "outcome" TEXT NOT NULL,
    "rawPayload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentCallback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment"."FeeWaiver" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "approvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeeWaiver_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment"."ObjectionPayment" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "objectionId" TEXT NOT NULL,
    "answerKeyVersionId" TEXT NOT NULL,
    "questionNumber" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL DEFAULT 'PENDING',
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "ObjectionPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment"."Refund" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "attemptId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "reason" "payment"."RefundReason" NOT NULL,
    "status" "payment"."RefundStatus" NOT NULL DEFAULT 'PENDING',
    "gatewayRefundId" TEXT,
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment"."PaymentTransaction" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "type" "payment"."LedgerEntryType" NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "gatewayReference" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam"."Exam" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "exam"."ExamStatus" NOT NULL DEFAULT 'DRAFT',
    "totalQuestions" INTEGER NOT NULL,
    "allocationSeed" INTEGER NOT NULL DEFAULT 42,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Exam_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam"."ExamShift" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExamShift_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam"."District" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "state" TEXT NOT NULL,

    CONSTRAINT "District_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam"."ExamCentre" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "districtId" TEXT NOT NULL,
    "status" "exam"."CentreStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExamCentre_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam"."CentreCapacity" (
    "id" TEXT NOT NULL,
    "centreId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "totalSeats" INTEGER NOT NULL,
    "groundFloorSeats" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CentreCapacity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam"."SeatAllocation" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "candidateSnapshot" JSONB NOT NULL,
    "preferences" TEXT[],
    "submittedAt" TIMESTAMP(3) NOT NULL,
    "needsGroundFloor" BOOLEAN NOT NULL DEFAULT false,
    "needsScribe" BOOLEAN NOT NULL DEFAULT false,
    "status" "exam"."AllocationStatus" NOT NULL DEFAULT 'AWAITING_PAYMENT',
    "rollNumber" TEXT,
    "capacityId" TEXT,
    "seatNumber" INTEGER,
    "preferenceMatched" INTEGER,
    "allocationVersion" INTEGER NOT NULL DEFAULT 0,
    "allocatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SeatAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam"."ScribeRequirement" (
    "id" TEXT NOT NULL,
    "allocationId" TEXT NOT NULL,
    "status" "exam"."ScribeStatus" NOT NULL DEFAULT 'REQUESTED',
    "scribeName" TEXT,
    "scribeQualification" TEXT,
    "extraTimeMinutes" INTEGER NOT NULL DEFAULT 20,
    "reviewedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScribeRequirement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admitcard"."AdmitCard" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "rollNumber" TEXT NOT NULL,
    "status" "admitcard"."AdmitCardStatus" NOT NULL DEFAULT 'ACTIVE',
    "currentVersion" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdmitCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admitcard"."AdmitCardVersion" (
    "id" TEXT NOT NULL,
    "admitCardId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "details" JSONB NOT NULL,
    "status" "admitcard"."CardVersionStatus" NOT NULL DEFAULT 'QUEUED',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "nextRunAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedBy" TEXT,
    "lockedUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "pdfKey" TEXT,
    "pdfSha256" TEXT,
    "qrToken" TEXT,
    "generatedAt" TIMESTAMP(3),
    "invalidatedAt" TIMESTAMP(3),
    "invalidationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdmitCardVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admitcard"."QRVerification" (
    "id" TEXT NOT NULL,
    "admitCardVersionId" TEXT,
    "rollNumber" TEXT,
    "result" TEXT NOT NULL,
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QRVerification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scanning"."ScanningHub" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "apiKeyHash" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScanningHub_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scanning"."ScanningBatch" (
    "id" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "batchCode" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "expectedSheets" INTEGER NOT NULL,
    "manifestSha256" TEXT NOT NULL,
    "status" "scanning"."BatchStatus" NOT NULL DEFAULT 'UPLOADING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ScanningBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scanning"."AnswerSheet" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "examId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "rollNumber" TEXT NOT NULL,
    "responses" JSONB NOT NULL,
    "status" "scanning"."SheetStatus" NOT NULL DEFAULT 'RECEIVED',
    "sentForScoringAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnswerSheet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scanning"."SheetImage" (
    "id" TEXT NOT NULL,
    "answerSheetId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "isCorrupt" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SheetImage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scanning"."ManualReview" (
    "id" TEXT NOT NULL,
    "answerSheetId" TEXT NOT NULL,
    "reason" "scanning"."ReviewReason" NOT NULL,
    "status" "scanning"."ReviewStatus" NOT NULL DEFAULT 'OPEN',
    "resolution" JSONB,
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ManualReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scanning"."Attendance" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "rollNumber" TEXT NOT NULL,
    "centreCode" TEXT NOT NULL,
    "status" "scanning"."AttendanceStatus" NOT NULL,
    "markedBy" TEXT NOT NULL,
    "markedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Attendance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scoring"."AnswerKey" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnswerKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scoring"."AnswerKeyVersion" (
    "id" TEXT NOT NULL,
    "answerKeyId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "scoring"."KeyVersionStatus" NOT NULL DEFAULT 'DRAFT',
    "reason" TEXT,
    "createdBy" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnswerKeyVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scoring"."Question" (
    "id" TEXT NOT NULL,
    "answerKeyVersionId" TEXT NOT NULL,
    "questionNumber" INTEGER NOT NULL,
    "correctOptions" TEXT[],
    "isDropped" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "Question_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scoring"."AnswerKeyObjection" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "answerKeyVersionId" TEXT NOT NULL,
    "questionNumber" INTEGER NOT NULL,
    "claimedOptions" TEXT[],
    "justification" TEXT NOT NULL,
    "status" "scoring"."ObjectionStatus" NOT NULL DEFAULT 'PAYMENT_PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnswerKeyObjection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scoring"."ObjectionReview" (
    "id" TEXT NOT NULL,
    "objectionId" TEXT NOT NULL,
    "reviewerId" TEXT NOT NULL,
    "decision" "scoring"."ObjectionStatus" NOT NULL,
    "remarks" TEXT NOT NULL,
    "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ObjectionReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scoring"."SheetResponse" (
    "id" TEXT NOT NULL,
    "answerSheetId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "rollNumber" TEXT NOT NULL,
    "responses" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SheetResponse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scoring"."ScoringJob" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "answerKeyVersionId" TEXT NOT NULL,
    "type" "scoring"."ScoringJobType" NOT NULL,
    "status" "scoring"."JobStatus" NOT NULL DEFAULT 'QUEUED',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "nextRunAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedBy" TEXT,
    "lockedUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "sheetsScored" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ScoringJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scoring"."Score" (
    "id" TEXT NOT NULL,
    "answerSheetId" TEXT NOT NULL,
    "rollNumber" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "answerKeyVersionId" TEXT NOT NULL,
    "scoringVersion" INTEGER NOT NULL,
    "scoringJobId" TEXT NOT NULL,
    "correctCount" INTEGER NOT NULL,
    "wrongCount" INTEGER NOT NULL,
    "blankCount" INTEGER NOT NULL,
    "droppedCount" INTEGER NOT NULL,
    "rawScore" DECIMAL(8,2) NOT NULL,
    "isCurrent" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Score_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "result"."Result" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "rollNumber" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "candidateName" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "dateOfBirth" DATE NOT NULL,
    "applicationSubmittedAt" TIMESTAMP(3) NOT NULL,
    "shiftId" TEXT NOT NULL,
    "rawScore" DECIMAL(8,2),
    "correctCount" INTEGER,
    "wrongCount" INTEGER,
    "scoreId" TEXT,
    "answerKeyVersionId" TEXT,
    "scoredAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Result_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "result"."NormalisationVersion" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "method" TEXT NOT NULL,
    "shiftStats" JSONB NOT NULL,
    "globalStats" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NormalisationVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "result"."ResultRevision" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "normalisationVersionId" TEXT NOT NULL,
    "status" "result"."RevisionStatus" NOT NULL DEFAULT 'DRAFT',
    "reason" TEXT NOT NULL,
    "inputChecksum" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "releaseAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResultRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "result"."CandidateRank" (
    "id" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "rollNumber" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "candidateName" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "rawScore" DECIMAL(8,2) NOT NULL,
    "normalisedScore" DECIMAL(12,5) NOT NULL,
    "overallRank" INTEGER NOT NULL,
    "categoryRank" INTEGER NOT NULL,

    CONSTRAINT "CandidateRank_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "result"."MeritList" (
    "id" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "candidateCount" INTEGER NOT NULL,
    "topScore" DECIMAL(12,5) NOT NULL,
    "lowestScore" DECIMAL(12,5) NOT NULL,

    CONSTRAINT "MeritList_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification"."NotificationTemplate" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification"."Contact" (
    "candidateId" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "whatsappPhone" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Contact_pkey" PRIMARY KEY ("candidateId")
);

-- CreateTable
CREATE TABLE "notification"."Notification" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "candidateId" TEXT,
    "phone" TEXT NOT NULL,
    "whatsappPhone" TEXT,
    "templateCode" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "campaign" TEXT,
    "status" "notification"."NotificationStatus" NOT NULL DEFAULT 'QUEUED',
    "deliveredChannel" "notification"."Channel",
    "priority" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 6,
    "nextRunAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedBy" TEXT,
    "lockedUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification"."NotificationAttempt" (
    "id" TEXT NOT NULL,
    "notificationId" TEXT NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "channel" "notification"."Channel" NOT NULL,
    "vendorMessageId" TEXT,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotificationAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification"."NotificationDelivery" (
    "id" TEXT NOT NULL,
    "vendorMessageId" TEXT NOT NULL,
    "attemptId" TEXT,
    "channel" "notification"."Channel" NOT NULL,
    "status" TEXT NOT NULL,
    "rawPayload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotificationDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "department"."Department" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contactEmail" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Department_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "department"."RecruitmentPost" (
    "id" TEXT NOT NULL,
    "departmentId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "vacancies" JSONB NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecruitmentPost_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "department"."DepartmentWebhook" (
    "id" TEXT NOT NULL,
    "departmentId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DepartmentWebhook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "department"."DepartmentDelivery" (
    "id" TEXT NOT NULL,
    "departmentId" TEXT NOT NULL,
    "webhookId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "department"."DeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 8,
    "nextRunAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedBy" TEXT,
    "lockedUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "responseStatus" INTEGER,
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DepartmentDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "department"."DepartmentSelection" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "resultRevision" INTEGER NOT NULL,
    "rollNumber" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "candidateName" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "overallRank" INTEGER NOT NULL,
    "selectedAgainst" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DepartmentSelection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OutboxEvent_source_publishedAt_occurredAt_idx" ON "platform"."OutboxEvent"("source", "publishedAt", "occurredAt");

-- CreateIndex
CREATE INDEX "AuditLog_entityType_entityId_idx" ON "platform"."AuditLog"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "AuditLog_actorId_idx" ON "platform"."AuditLog"("actorId");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "identity"."User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_phone_key" ON "identity"."User"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "Role_code_key" ON "identity"."Role"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Permission_code_key" ON "identity"."Permission"("code");

-- CreateIndex
CREATE INDEX "OtpVerification_phone_purpose_createdAt_idx" ON "identity"."OtpVerification"("phone", "purpose", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Candidate_userId_key" ON "application"."Candidate"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CandidateAddress_candidateId_key" ON "application"."CandidateAddress"("candidateId");

-- CreateIndex
CREATE UNIQUE INDEX "CandidatePhoto_candidateId_key" ON "application"."CandidatePhoto"("candidateId");

-- CreateIndex
CREATE UNIQUE INDEX "CandidateDocument_candidateId_type_key" ON "application"."CandidateDocument"("candidateId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "CandidateApplication_applicationNumber_key" ON "application"."CandidateApplication"("applicationNumber");

-- CreateIndex
CREATE INDEX "CandidateApplication_examId_status_idx" ON "application"."CandidateApplication"("examId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CandidateApplication_candidateId_examId_key" ON "application"."CandidateApplication"("candidateId", "examId");

-- CreateIndex
CREATE UNIQUE INDEX "CandidatePreference_applicationId_preferenceOrder_key" ON "application"."CandidatePreference"("applicationId", "preferenceOrder");

-- CreateIndex
CREATE UNIQUE INDEX "CandidatePreference_applicationId_districtCode_key" ON "application"."CandidatePreference"("applicationId", "districtCode");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_succeededAttemptId_key" ON "payment"."Payment"("succeededAttemptId");

-- CreateIndex
CREATE INDEX "Payment_candidateId_idx" ON "payment"."Payment"("candidateId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_purpose_referenceId_key" ON "payment"."Payment"("purpose", "referenceId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_idempotencyKey_key" ON "payment"."PaymentAttempt"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_gatewayOrderId_key" ON "payment"."PaymentAttempt"("gatewayOrderId");

-- CreateIndex
CREATE INDEX "PaymentAttempt_status_createdAt_idx" ON "payment"."PaymentAttempt"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentCallback_gatewayEventId_key" ON "payment"."PaymentCallback"("gatewayEventId");

-- CreateIndex
CREATE UNIQUE INDEX "FeeWaiver_paymentId_key" ON "payment"."FeeWaiver"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "ObjectionPayment_paymentId_key" ON "payment"."ObjectionPayment"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "ObjectionPayment_objectionId_key" ON "payment"."ObjectionPayment"("objectionId");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_idempotencyKey_key" ON "payment"."Refund"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Refund_status_idx" ON "payment"."Refund"("status");

-- CreateIndex
CREATE INDEX "PaymentTransaction_paymentId_idx" ON "payment"."PaymentTransaction"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentTransaction_type_gatewayReference_key" ON "payment"."PaymentTransaction"("type", "gatewayReference");

-- CreateIndex
CREATE UNIQUE INDEX "Exam_code_key" ON "exam"."Exam"("code");

-- CreateIndex
CREATE UNIQUE INDEX "ExamShift_examId_code_key" ON "exam"."ExamShift"("examId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "District_code_key" ON "exam"."District"("code");

-- CreateIndex
CREATE UNIQUE INDEX "ExamCentre_code_key" ON "exam"."ExamCentre"("code");

-- CreateIndex
CREATE UNIQUE INDEX "CentreCapacity_centreId_shiftId_key" ON "exam"."CentreCapacity"("centreId", "shiftId");

-- CreateIndex
CREATE UNIQUE INDEX "SeatAllocation_rollNumber_key" ON "exam"."SeatAllocation"("rollNumber");

-- CreateIndex
CREATE INDEX "SeatAllocation_examId_status_idx" ON "exam"."SeatAllocation"("examId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SeatAllocation_examId_applicationId_key" ON "exam"."SeatAllocation"("examId", "applicationId");

-- CreateIndex
CREATE UNIQUE INDEX "SeatAllocation_capacityId_seatNumber_key" ON "exam"."SeatAllocation"("capacityId", "seatNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ScribeRequirement_allocationId_key" ON "exam"."ScribeRequirement"("allocationId");

-- CreateIndex
CREATE INDEX "AdmitCard_candidateId_idx" ON "admitcard"."AdmitCard"("candidateId");

-- CreateIndex
CREATE UNIQUE INDEX "AdmitCard_examId_applicationId_key" ON "admitcard"."AdmitCard"("examId", "applicationId");

-- CreateIndex
CREATE INDEX "AdmitCardVersion_status_priority_nextRunAt_idx" ON "admitcard"."AdmitCardVersion"("status", "priority", "nextRunAt");

-- CreateIndex
CREATE UNIQUE INDEX "AdmitCardVersion_admitCardId_version_key" ON "admitcard"."AdmitCardVersion"("admitCardId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ScanningHub_code_key" ON "scanning"."ScanningHub"("code");

-- CreateIndex
CREATE UNIQUE INDEX "ScanningBatch_hubId_batchCode_key" ON "scanning"."ScanningBatch"("hubId", "batchCode");

-- CreateIndex
CREATE INDEX "AnswerSheet_examId_rollNumber_idx" ON "scanning"."AnswerSheet"("examId", "rollNumber");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerSheet_batchId_sequence_key" ON "scanning"."AnswerSheet"("batchId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "SheetImage_answerSheetId_key" ON "scanning"."SheetImage"("answerSheetId");

-- CreateIndex
CREATE INDEX "ManualReview_status_idx" ON "scanning"."ManualReview"("status");

-- CreateIndex
CREATE UNIQUE INDEX "ManualReview_answerSheetId_reason_key" ON "scanning"."ManualReview"("answerSheetId", "reason");

-- CreateIndex
CREATE UNIQUE INDEX "Attendance_examId_rollNumber_key" ON "scanning"."Attendance"("examId", "rollNumber");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerKey_examId_shiftId_key" ON "scoring"."AnswerKey"("examId", "shiftId");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerKeyVersion_answerKeyId_version_key" ON "scoring"."AnswerKeyVersion"("answerKeyId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Question_answerKeyVersionId_questionNumber_key" ON "scoring"."Question"("answerKeyVersionId", "questionNumber");

-- CreateIndex
CREATE INDEX "AnswerKeyObjection_status_idx" ON "scoring"."AnswerKeyObjection"("status");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerKeyObjection_candidateId_answerKeyVersionId_questionN_key" ON "scoring"."AnswerKeyObjection"("candidateId", "answerKeyVersionId", "questionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ObjectionReview_objectionId_key" ON "scoring"."ObjectionReview"("objectionId");

-- CreateIndex
CREATE UNIQUE INDEX "SheetResponse_answerSheetId_key" ON "scoring"."SheetResponse"("answerSheetId");

-- CreateIndex
CREATE INDEX "SheetResponse_examId_shiftId_idx" ON "scoring"."SheetResponse"("examId", "shiftId");

-- CreateIndex
CREATE INDEX "ScoringJob_status_priority_nextRunAt_idx" ON "scoring"."ScoringJob"("status", "priority", "nextRunAt");

-- CreateIndex
CREATE INDEX "Score_examId_shiftId_isCurrent_idx" ON "scoring"."Score"("examId", "shiftId", "isCurrent");

-- CreateIndex
CREATE UNIQUE INDEX "Score_answerSheetId_answerKeyVersionId_scoringVersion_key" ON "scoring"."Score"("answerSheetId", "answerKeyVersionId", "scoringVersion");

-- CreateIndex
CREATE INDEX "Result_examId_shiftId_idx" ON "result"."Result"("examId", "shiftId");

-- CreateIndex
CREATE UNIQUE INDEX "Result_examId_rollNumber_key" ON "result"."Result"("examId", "rollNumber");

-- CreateIndex
CREATE UNIQUE INDEX "NormalisationVersion_examId_version_key" ON "result"."NormalisationVersion"("examId", "version");

-- CreateIndex
CREATE INDEX "ResultRevision_status_releaseAt_idx" ON "result"."ResultRevision"("status", "releaseAt");

-- CreateIndex
CREATE UNIQUE INDEX "ResultRevision_examId_revisionNumber_key" ON "result"."ResultRevision"("examId", "revisionNumber");

-- CreateIndex
CREATE INDEX "CandidateRank_candidateId_idx" ON "result"."CandidateRank"("candidateId");

-- CreateIndex
CREATE UNIQUE INDEX "CandidateRank_revisionId_rollNumber_key" ON "result"."CandidateRank"("revisionId", "rollNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CandidateRank_revisionId_overallRank_key" ON "result"."CandidateRank"("revisionId", "overallRank");

-- CreateIndex
CREATE UNIQUE INDEX "MeritList_revisionId_category_key" ON "result"."MeritList"("revisionId", "category");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationTemplate_code_key" ON "notification"."NotificationTemplate"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_idempotencyKey_key" ON "notification"."Notification"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Notification_status_priority_nextRunAt_idx" ON "notification"."Notification"("status", "priority", "nextRunAt");

-- CreateIndex
CREATE INDEX "Notification_campaign_idx" ON "notification"."Notification"("campaign");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationAttempt_vendorMessageId_key" ON "notification"."NotificationAttempt"("vendorMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationAttempt_notificationId_attemptNumber_key" ON "notification"."NotificationAttempt"("notificationId", "attemptNumber");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationDelivery_vendorMessageId_key" ON "notification"."NotificationDelivery"("vendorMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "Department_code_key" ON "department"."Department"("code");

-- CreateIndex
CREATE INDEX "RecruitmentPost_examId_idx" ON "department"."RecruitmentPost"("examId");

-- CreateIndex
CREATE UNIQUE INDEX "RecruitmentPost_departmentId_code_key" ON "department"."RecruitmentPost"("departmentId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "DepartmentWebhook_departmentId_url_key" ON "department"."DepartmentWebhook"("departmentId", "url");

-- CreateIndex
CREATE UNIQUE INDEX "DepartmentDelivery_idempotencyKey_key" ON "department"."DepartmentDelivery"("idempotencyKey");

-- CreateIndex
CREATE INDEX "DepartmentDelivery_status_priority_nextRunAt_idx" ON "department"."DepartmentDelivery"("status", "priority", "nextRunAt");

-- CreateIndex
CREATE INDEX "DepartmentSelection_examId_resultRevision_idx" ON "department"."DepartmentSelection"("examId", "resultRevision");

-- CreateIndex
CREATE UNIQUE INDEX "DepartmentSelection_postId_resultRevision_rollNumber_key" ON "department"."DepartmentSelection"("postId", "resultRevision", "rollNumber");

-- AddForeignKey
ALTER TABLE "identity"."RolePermission" ADD CONSTRAINT "RolePermission_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "identity"."Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."RolePermission" ADD CONSTRAINT "RolePermission_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "identity"."Permission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."UserRole" ADD CONSTRAINT "UserRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "identity"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity"."UserRole" ADD CONSTRAINT "UserRole_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "identity"."Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application"."Candidate" ADD CONSTRAINT "Candidate_userId_fkey" FOREIGN KEY ("userId") REFERENCES "identity"."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application"."CandidateAddress" ADD CONSTRAINT "CandidateAddress_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "application"."Candidate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application"."CandidatePhoto" ADD CONSTRAINT "CandidatePhoto_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "application"."Candidate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application"."CandidateDocument" ADD CONSTRAINT "CandidateDocument_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "application"."Candidate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application"."CandidateApplication" ADD CONSTRAINT "CandidateApplication_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "application"."Candidate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application"."CandidatePreference" ADD CONSTRAINT "CandidatePreference_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "application"."CandidateApplication"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment"."PaymentAttempt" ADD CONSTRAINT "PaymentAttempt_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payment"."Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment"."PaymentCallback" ADD CONSTRAINT "PaymentCallback_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "payment"."PaymentAttempt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment"."FeeWaiver" ADD CONSTRAINT "FeeWaiver_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payment"."Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment"."ObjectionPayment" ADD CONSTRAINT "ObjectionPayment_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payment"."Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment"."Refund" ADD CONSTRAINT "Refund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payment"."Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment"."PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payment"."Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam"."ExamShift" ADD CONSTRAINT "ExamShift_examId_fkey" FOREIGN KEY ("examId") REFERENCES "exam"."Exam"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam"."ExamCentre" ADD CONSTRAINT "ExamCentre_districtId_fkey" FOREIGN KEY ("districtId") REFERENCES "exam"."District"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam"."CentreCapacity" ADD CONSTRAINT "CentreCapacity_centreId_fkey" FOREIGN KEY ("centreId") REFERENCES "exam"."ExamCentre"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam"."CentreCapacity" ADD CONSTRAINT "CentreCapacity_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "exam"."ExamShift"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam"."SeatAllocation" ADD CONSTRAINT "SeatAllocation_capacityId_fkey" FOREIGN KEY ("capacityId") REFERENCES "exam"."CentreCapacity"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam"."ScribeRequirement" ADD CONSTRAINT "ScribeRequirement_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "exam"."SeatAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admitcard"."AdmitCardVersion" ADD CONSTRAINT "AdmitCardVersion_admitCardId_fkey" FOREIGN KEY ("admitCardId") REFERENCES "admitcard"."AdmitCard"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admitcard"."QRVerification" ADD CONSTRAINT "QRVerification_admitCardVersionId_fkey" FOREIGN KEY ("admitCardVersionId") REFERENCES "admitcard"."AdmitCardVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scanning"."ScanningBatch" ADD CONSTRAINT "ScanningBatch_hubId_fkey" FOREIGN KEY ("hubId") REFERENCES "scanning"."ScanningHub"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scanning"."AnswerSheet" ADD CONSTRAINT "AnswerSheet_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "scanning"."ScanningBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scanning"."SheetImage" ADD CONSTRAINT "SheetImage_answerSheetId_fkey" FOREIGN KEY ("answerSheetId") REFERENCES "scanning"."AnswerSheet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scanning"."ManualReview" ADD CONSTRAINT "ManualReview_answerSheetId_fkey" FOREIGN KEY ("answerSheetId") REFERENCES "scanning"."AnswerSheet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scoring"."AnswerKeyVersion" ADD CONSTRAINT "AnswerKeyVersion_answerKeyId_fkey" FOREIGN KEY ("answerKeyId") REFERENCES "scoring"."AnswerKey"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scoring"."Question" ADD CONSTRAINT "Question_answerKeyVersionId_fkey" FOREIGN KEY ("answerKeyVersionId") REFERENCES "scoring"."AnswerKeyVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scoring"."AnswerKeyObjection" ADD CONSTRAINT "AnswerKeyObjection_answerKeyVersionId_fkey" FOREIGN KEY ("answerKeyVersionId") REFERENCES "scoring"."AnswerKeyVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scoring"."ObjectionReview" ADD CONSTRAINT "ObjectionReview_objectionId_fkey" FOREIGN KEY ("objectionId") REFERENCES "scoring"."AnswerKeyObjection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scoring"."ScoringJob" ADD CONSTRAINT "ScoringJob_answerKeyVersionId_fkey" FOREIGN KEY ("answerKeyVersionId") REFERENCES "scoring"."AnswerKeyVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scoring"."Score" ADD CONSTRAINT "Score_answerSheetId_fkey" FOREIGN KEY ("answerSheetId") REFERENCES "scoring"."SheetResponse"("answerSheetId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scoring"."Score" ADD CONSTRAINT "Score_answerKeyVersionId_fkey" FOREIGN KEY ("answerKeyVersionId") REFERENCES "scoring"."AnswerKeyVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scoring"."Score" ADD CONSTRAINT "Score_scoringJobId_fkey" FOREIGN KEY ("scoringJobId") REFERENCES "scoring"."ScoringJob"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "result"."ResultRevision" ADD CONSTRAINT "ResultRevision_normalisationVersionId_fkey" FOREIGN KEY ("normalisationVersionId") REFERENCES "result"."NormalisationVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "result"."CandidateRank" ADD CONSTRAINT "CandidateRank_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "result"."ResultRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "result"."MeritList" ADD CONSTRAINT "MeritList_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "result"."ResultRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification"."NotificationAttempt" ADD CONSTRAINT "NotificationAttempt_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "notification"."Notification"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification"."NotificationDelivery" ADD CONSTRAINT "NotificationDelivery_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "notification"."NotificationAttempt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "department"."RecruitmentPost" ADD CONSTRAINT "RecruitmentPost_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "department"."Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "department"."DepartmentWebhook" ADD CONSTRAINT "DepartmentWebhook_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "department"."Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "department"."DepartmentDelivery" ADD CONSTRAINT "DepartmentDelivery_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "department"."Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "department"."DepartmentDelivery" ADD CONSTRAINT "DepartmentDelivery_webhookId_fkey" FOREIGN KEY ("webhookId") REFERENCES "department"."DepartmentWebhook"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "department"."DepartmentSelection" ADD CONSTRAINT "DepartmentSelection_postId_fkey" FOREIGN KEY ("postId") REFERENCES "department"."RecruitmentPost"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
